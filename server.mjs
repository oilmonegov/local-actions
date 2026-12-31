import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createApp } from './lib/app.mjs';
import { dockerInfo, limitProcessors, memoryOf } from './lib/docker.mjs';
import { GitHub, parseRemote } from './lib/github.mjs';
import { dockerReader, Governor } from './lib/governor.mjs';
import { Reporter } from './lib/report.mjs';
import { Runner } from './lib/runner.mjs';
import { Store } from './lib/store.mjs';

/* Runs inside the container that "local-actions up" starts. */

const { config, instance, version, mark, report, address } = JSON.parse(process.env.LOCAL_ACTIONS);
const token = process.env.LOCAL_ACTIONS_TOKEN;
// Nothing that we start may find it.
delete process.env.LOCAL_ACTIONS_TOKEN;

const data = '/data';
mkdirSync(data, { recursive: true });
const store = new Store(data, config.keep);
const info = await dockerInfo();
const about = {
    version,
    mark,
    repo: instance.repo,
    act: process.env.ACT_VERSION,
    image: config.image,
    dockerVersion: info.version,
    architecture: info.architecture,
};

let runner;
const governor = new Governor({
    cpus: info.cpus,
    readDocker: dockerReader(),
    usage: async (name) => {
        const all = await Promise.all(runner.containersOf(name).map((id) => memoryOf(id).catch(() => 0)));

        return all.reduce((sum, one) => sum + one, 0);
    },
    limit: (name, processors) =>
        Promise.all(runner.containersOf(name).map((id) => limitProcessors(id, processors))),
    settings: () => runner?.budget ?? config,
});
const remote = parseRemote(address, config.repository);
const github = remote && token ? new GitHub({ ...remote, token }) : null;
const reporter = github && report ? new Reporter({ github, mode: config.report, store, about }) : null;
runner = new Runner({
    repository: '/repo.git',
    data,
    config,
    instance,
    store,
    governor,
    remote,
    github,
    reporter,
    secretsFile: '/secrets.env',
    catchUpAfter: 30_000,
});
const app = createApp({ runner, store, governor, reporter, about });

/** Does this again and again, never twice at once, and says each new problem once. */
function every(time, task) {
    let last = null;
    const go = async () => {
        try {
            await task();
            last = null;
        } catch (error) {
            if (error.message !== last) {
                last = error.message;
                console.error(error.message);
            }
        }

        setTimeout(go, time);
    };
    void go();
}

await runner.recover();
runner.next();
every(3_000, () => runner.look());
every(60_000, () => runner.retryReports());
every(4_000, async () => {
    await governor.tick();
    runner.keepPeaks();
    app.tell('machine', app.machine());
});

const server = createServer(app.handle);
server.listen(4400, () => console.log(`Local Actions ${version} is ready for ${instance.repo}.`));

// Docker sends this when the container stops: end the runs, and take their containers with them.
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, async () => {
        await runner.stop();
        store.close();
        process.exit(0);
    });
}
