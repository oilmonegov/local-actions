import assert from 'node:assert/strict';
import { chmodSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, isBranch } from '../lib/app.mjs';
import { defaults } from '../lib/config.mjs';
import { Runner } from '../lib/runner.mjs';
import { Store } from '../lib/store.mjs';
import { whyQueued } from '../public/say.js';
import { commit, git, temporary, write } from './helpers.mjs';

const ci = `name: ci
on: { push: { branches: [main] }, pull_request: {} }
jobs:
    a: { runs-on: ubuntu-latest, steps: [{ run: echo }] }
    b: { needs: a, runs-on: ubuntu-latest, steps: [{ run: echo }] }
`;
const files = {
    '.github/workflows/ci.yml': ci,
    '.local-actions/workflows/only-here.yml': 'on: pull_request\njobs: { x: { runs-on: ubuntu-latest, steps: [{ run: echo }] } }',
    '.github/workflows/nightly.yml': 'name: nightly\non: { schedule: [{ cron: "0 0 * * *" }] }\njobs: { y: { runs-on: ubuntu-latest, steps: [] } }',
};

/** A repository with a remote, and a runner whose queue is on hold: nothing here needs Docker. */
async function setUp(t, { config = {}, github = null, reporter = null } = {}) {
    const folder = temporary(t);
    git(folder, 'init', '--quiet', '--bare', '--initial-branch=main', 'origin.git');
    git(folder, 'init', '--quiet', '--initial-branch=main', 'app');
    const app = join(folder, 'app');
    git(app, 'remote', 'add', 'origin', join(folder, 'origin.git'));
    commit(app, 'First', files);
    git(app, 'push', '--quiet', '--set-upstream', 'origin', 'main');
    const store = new Store(join(folder, 'data'));
    store.set('paused', true);
    const governor = { state: () => ({}), look() {}, releaseRun() {}, running: new Map(), host: null };
    const runner = new Runner({
        repository: join(app, '.git'), data: join(folder, 'data'), config: { ...defaults, ...config }, instance: { id: 'app-1a2b3c', repo: 'app' }, store, governor, remote: null, github, reporter, secretsFile: null,
    });
    await runner.look();
    t.after(async () => {
        await runner.sending;
        store.runs.forEach((run) => clearTimeout(run.timer));
        store.close();
    });
    const push = (branch, message, more = {}) => {
        if (branch !== 'main') {
            git(app, 'switch', '--quiet', ...(git(app, 'branch', '--list', branch) ? [branch] : ['--create', branch]));
        }

        const sha = commit(app, message, more);
        git(app, 'push', '--quiet', 'origin', branch);

        return sha;
    };

    return { app, store, runner, governor, push };
}

const queued = (runner) => runner.queue.map(({ file, event, branch }) => [file.split('/').at(-1), event, branch]);

test('a pushed branch puts every workflow it starts in the queue, also those that only run here', async (t) => {
    const { runner, push } = await setUp(t);
    assert.deepEqual(queued(runner), []);
    push('feature/x', 'Change');
    await runner.look();

    assert.deepEqual(queued(runner), [['ci.yml', 'pull_request', 'feature/x'], ['only-here.yml', 'pull_request', 'feature/x']]);
});

test('a newer commit takes the place of the run before it, and the same one is not checked twice', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'One');
    await runner.look();
    push('feature/x', 'Two');
    await runner.look();
    await runner.look();

    assert.deepEqual(store.runs.map(({ title, status }) => [title, status]), [['Two', 'queued'], ['Two', 'queued'], ['One', 'completed'], ['One', 'completed']]);
});

test('a run that a newer commit replaces names the newer run of its own workflow', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'One');
    await runner.look();
    push('feature/x', 'Two');
    await runner.look();

    for (const older of store.runs.filter(({ title }) => title === 'One')) {
        const newer = store.runs.find(({ title, file }) => title === 'Two' && file === older.file);
        assert.deepEqual([older.conclusion, older.reason], ['cancelled', `superseded by run ${newer.number}`]);
    }

    assert.equal(store.runs.length, 4);
});

/** As if it were going: its program ends as soon as it is told to, or goes on when "ends" is false. */
function going(runner, run, ends = false) {
    Object.assign(run, { status: 'in_progress', startedAt: 1 });
    runner.active.set(run.number, { run, program: { kill: () => ends && runner.active.delete(run.number) } });
}

test('a stopped run says who stopped it, and the first reason stays', async (t) => {
    const { ask, runner, store, push } = await serve(t);
    const restart = 'stopped by a restart of Local Actions';
    const [queuedRun] = await runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml' });
    await ask('POST', `/api/runs/${queuedRun.number}/cancel`);
    assert.equal(queuedRun.reason, 'cancelled by user');

    push('feature/x', 'One');
    const [run] = await runner.requestByHand({ branch: 'feature/x', file: '.github/workflows/ci.yml' });
    going(runner, run);
    await ask('POST', `/api/runs/${run.number}/cancel`);
    push('feature/x', 'Two');
    await runner.requestByHand({ branch: 'feature/x', file: '.github/workflows/ci.yml' });
    await ask('POST', `/api/runs/${run.number}/cancel`);
    runner.active.get(run.number).program.kill = () => runner.active.delete(run.number);
    await runner.stop();
    await runner.recover();
    assert.deepEqual([run.conclusion, run.reason], ['cancelled', 'cancelled by user']);

    const newest = store.runs[0];
    going(runner, newest, true);
    await runner.stop();
    assert.equal(newest.reason, restart);

    const [lost] = await runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml' });
    Object.assign(lost, { status: 'in_progress', startedAt: 1 });
    await runner.recover();
    assert.deepEqual([lost.conclusion, lost.reason], ['cancelled', restart]);
});

test('what was checked before the push only has to be reported after it', async (t) => {
    const told = [];
    const reporter = { send: async (run, expected) => told.push([run.number, expected.length]) };
    const { app, runner, store, push } = await setUp(t, { reporter });
    git(app, 'switch', '--quiet', '--create', 'feature/x');
    commit(app, 'Here first');
    const runs = await runner.requestByHand({ branch: 'feature/x' });
    runs.forEach((run) => Object.assign(run, { status: 'completed', conclusion: 'success' }));
    await runner.sending;
    told.length = 0;
    git(app, 'push', '--quiet', 'origin', 'feature/x');
    await runner.look();
    await runner.sending;

    assert.equal(store.runs.length, 2);
    assert.deepEqual(told.map(([, expected]) => expected), [2, 2]);
    assert.equal(store.runs[0].report.state, 'sent');
    void push;
});

test('it can watch some branches, or nothing', async (t) => {
    const { runner, store, push } = await setUp(t, { config: { watch: ['feature/x'] } });
    push('feature/y', 'Not this');
    await runner.look();
    assert.equal(store.runs.length, 0);
    push('feature/x', 'This');
    await runner.look();
    assert.equal(store.runs.length, 2);
    store.set('watch', false);
    push('feature/x', 'No more');
    await runner.look();
    assert.equal(store.runs.length, 2);
});

test('for pull requests, it checks each new commit against its own base, and leaves forks alone', async (t) => {
    let pulls = [];
    const github = { openPulls: async () => pulls, web: '' };
    const { app, runner, store, push } = await setUp(t, { config: { watch: 'pulls' }, github });
    git(app, 'push', '--quiet', 'origin', 'main:release');
    await runner.look();
    const sha = push('feature/x', 'Change');
    pulls = [
        { number: 4, branch: 'feature/x', sha, base: 'release', isFork: false },
        { number: 5, branch: 'evil', sha, base: 'main', isFork: true },
    ];
    runner.pullsAsked = 0;
    await runner.look();

    assert.deepEqual(store.runs.map(({ pull, base }) => [pull, base]), [[4, 'release'], [4, 'release']]);
});

test('pull requests and named branches can be watched together', async (t) => {
    let pulls = [];
    const github = { openPulls: async () => pulls, web: '' };
    const { runner, store, push } = await setUp(t, { config: { watch: ['pulls', 'release'] }, github });
    await runner.look();
    const sha = push('feature/x', 'Change');
    pulls = [{ number: 4, branch: 'feature/x', sha, base: 'main', isFork: false }];
    runner.pullsAsked = 0;
    await runner.look();
    assert.deepEqual(store.runs.map(({ pull }) => pull), [4, 4]);

    push('release', 'Merge');
    await runner.look();
    assert.deepEqual(store.runs.slice(0, 2).map(({ branch }) => branch), ['release', 'release']);

    push('other', 'No pull request, not named');
    await runner.look();
    assert.equal(store.runs.length, 4);
    assert.equal(runner.wants('pulls'), false, '"pulls" in the list is not a branch');
});

test('who asks again for a commit that still waits gets the same run', async (t) => {
    const { runner, store } = await setUp(t);
    const [first] = await runner.requestByHand({ branch: 'main' });
    const [again] = await runner.requestByHand({ branch: 'main' });
    const [part] = await runner.requestByHand({ branch: 'main', file: first.file, jobs: ['a'] });

    assert.equal(again.number, first.number);
    assert.notEqual(part.number, first.number);
    await runner.cancel(first);
    const [fresh] = await runner.requestByHand({ branch: 'main' });
    assert.ok(fresh.number > part.number, 'one that was stopped is not joined');
    assert.equal(store.runs.length, 3);
});

test('jobs can be chosen by hand, with what they need, and then do not speak for the whole', async (t) => {
    const { runner } = await setUp(t);
    const [run] = await runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml', jobs: ['b'] });

    assert.deepEqual(run.jobs.map(({ id }) => id), ['a', 'b']);
    assert.equal(run.partial, true);
    await assert.rejects(runner.requestByHand({ branch: 'nowhere' }), /no branch "nowhere"/);
    await assert.rejects(runner.requestByHand({ branch: 'main', file: 'x.yml' }), /has no x\.yml/);
    await assert.rejects(runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml', jobs: ['zz'] }), /no such job/);
});

test('a workflow file that is broken is a failed run, and not silence', async (t) => {
    const { runner, push } = await setUp(t);
    push('feature/x', 'Break it', { '.github/workflows/bad.yml': 'jobs: [' });
    const runs = await runner.requestByHand({ branch: 'feature/x' });
    const bad = runs.find(({ file }) => file.endsWith('bad.yml'));

    assert.equal(bad.conclusion, 'failure');
    assert.match(bad.annotations[0].message, /cannot be read/);
});

test('re-running what failed takes along what waited for it', async (t) => {
    const { runner } = await setUp(t);
    const [run] = await runner.requestByHand({ branch: 'main' });
    Object.assign(run, { status: 'completed', conclusion: 'failure' });
    run.jobs[0].conclusion = 'failure';
    run.jobs[1].conclusion = 'skipped';
    const again = await runner.rerun(run, true);

    assert.deepEqual(again.only, ['a', 'b']);
    assert.equal(again.attemptOf, run.number);
    assert.equal(again.partial, false);
});

/** Runs that only go on the list: "end" takes one off again, and lets the queue go on. */
function standIn(runner) {
    runner.carryOut = async (run) => {
        run.status = 'in_progress';
        runner.active.set(run.number, { run, program: { kill() {} } });
    };

    return (run) => {
        run.status = 'completed';
        runner.active.delete(run.number);
        runner.next();
    };
}

const ciRun = async (runner, branch) => (await runner.requestByHand({ branch, file: '.github/workflows/ci.yml' }))[0];

test('as many runs of one workflow go together as the budget has jobs, and four for "auto"', async (t) => {
    for (const [jobs, most, chosen] of [[1, 1], [2, 2], [3, 3], ['auto', 4], [1, 3, 3]]) {
        const { runner, store, push } = await setUp(t, { config: { jobs } });
        const end = standIn(runner);

        if (chosen) {
            store.set('jobs', chosen);
        }

        const runs = [];

        for (let at = 0; at <= most; at++) {
            push(`feature/${at}`, 'Change');
            runs.push(await ciRun(runner, `feature/${at}`));
        }

        runner.next();
        assert.equal(runner.active.size, 0, 'a held queue starts nothing');
        runner.pause(false);
        assert.deepEqual(runs.map(({ status }) => status), [...Array(most).fill('in_progress'), 'queued'], `jobs ${chosen ?? jobs}`);
        end(runs[0]);
        assert.equal(runs.at(-1).status, 'in_progress');
    }
});

test('a run waits for one of its workflow and branch, also a cancelled one, and lets others pass', async (t) => {
    const { runner, push } = await setUp(t, { config: { jobs: 3 } });
    const end = standIn(runner);
    runner.pause(false);
    push('feature/x', 'One');
    const first = await ciRun(runner, 'feature/x');
    push('feature/x', 'Two');
    const second = await ciRun(runner, 'feature/x');
    push('feature/y', 'Other');
    const other = await ciRun(runner, 'feature/y');

    assert.equal(first.cancelling, true);
    assert.deepEqual([first, second, other].map(({ status }) => status), ['in_progress', 'queued', 'in_progress']);
    end(first);
    assert.equal(second.status, 'in_progress');
});

test('a local Docker action keeps runs of one workflow apart, for they would share its image', async (t) => {
    const { app, runner, push } = await setUp(t);
    standIn(runner);
    const ask = async (branch) => {
        git(app, 'switch', '--quiet', 'main');
        const sha = push(branch, 'Action', { '.github/actions/x/action.yml': `runs: { using: 'docker', image: Dockerfile }\n`, note: branch });
        return runner.request({ branch, sha, event: 'push', workflow: (await runner.workflowsAt(sha)).find(({ file }) => file.endsWith('ci.yml')) });
    };

    const first = await ask('one');
    const second = await ask('two');

    assert.equal(first.builds, true);
    assert.equal(second.status, 'queued');
    assert.equal(whyQueued(second, [{ ...first, status: 'in_progress' }], { budget: { jobs: 2 } }), `Run ${first.number} of the same workflow is running.`);
});

test('runs that go together share nothing that act writes, and an action folder is used again', async (t) => {
    const { runner, store, push } = await setUp(t, { config: { jobs: 3 } });
    const folder = temporary(t);
    // An act that writes down how it was called, and goes on until it may end.
    write(folder, {
        act: `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(\`${folder}/\${process.pid}.tmp\`, JSON.stringify({ args: process.argv.slice(2), host: process.env.DOCKER_HOST }));
fs.renameSync(\`${folder}/\${process.pid}.tmp\`, \`${folder}/\${process.pid}.json\`);
setInterval(() => fs.existsSync('${folder}/end') && process.exit(0), 20);
`,
    });
    chmodSync(join(folder, 'act'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${folder}:${path}`;
    t.after(() => {
        write(folder, { end: '' });
        process.env.PATH = path;
    });
    // High numbers, so that no socket or port of a Local Actions that runs on this computer is taken.
    store.add({ number: 7_000_000 + (process.pid % 9000), workflow: '', branch: '', headSha: '', status: 'completed', conclusion: null, jobs: [], createdAt: 0 });

    const until = async (done) => {
        for (let tries = 0; !done(); tries++) {
            assert.ok(tries < 500, 'it took too long');
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    };
    const calls = () => readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => {
        const { args, host } = JSON.parse(readFileSync(join(folder, name), 'utf8'));
        const of = (flag) => args[args.indexOf(flag) + 1];

        return { of, host, actions: of('--action-cache-path') };
    });

    push('feature/x', 'One');
    push('feature/y', 'Two');
    await ciRun(runner, 'feature/x');
    await ciRun(runner, 'feature/y');
    await runner.requestByHand({ branch: 'feature/x', file: '.local-actions/workflows/only-here.yml' });
    runner.pause(false);
    await until(() => calls().length === 3);
    const together = calls().filter(({ of }) => of('--workflows').endsWith('ci.yml'));
    const [one, two] = together;

    for (const flag of ['--action-cache-path', '--directory', '--workflows', '--eventpath', '--artifact-server-path', '--artifact-server-port']) {
        assert.notEqual(one.of(flag), two.of(flag), flag);
    }

    assert.notEqual(one.host, two.host);
    assert.equal(new Set(calls().map(({ actions }) => actions)).size, 3, 'another workflow has its own');

    write(folder, { end: '' });
    await until(() => !runner.active.size);
    const before = calls();
    await ciRun(runner, 'main');
    await until(() => !runner.active.size && calls().length === 4);
    const after = calls().find(({ host }) => !before.some((call) => call.host === host));

    assert.ok(together.some(({ actions }) => actions === after.actions));
});

test('names of branches are safe to hand to git', () => {
    ['main', 'feature/x-1', 'fix#12', 'a+b', 'dependabot/npm/x@1.2'].forEach((name) => assert.ok(isBranch(name), name));
    ['', '-x', '--upload-pack=x', 'a..b', 'a b', 'a:b', 'a~1', 'a^', 'a\nb', '/a', 'a/', '../a', 'a@{1}', 7, null].forEach((name) => assert.ok(!isBranch(name), String(name)));
});

async function serve(t) {
    const all = await setUp(t);
    const app = createApp({ ...all, reporter: null, about: { repo: 'app' } });
    const server = createServer(app.handle);
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const { port } = server.address();
    const ask = (method, path, { body, headers = {} } = {}) =>
        new Promise((resolve, reject) => {
            request({ port, host: '127.0.0.1', method, path, headers: { Host: `localhost:${port}`, 'X-Local-Actions': '1', ...headers } }, async (response) => {
                let text = '';
                for await (const part of response) text += part;
                resolve({ status: response.statusCode, text, headers: response.headers });
            })
                .on('error', reject)
                .end(body && JSON.stringify(body));
        });

    return { ...all, ask };
}

test('only this computer may ask, and another website cannot start anything', async (t) => {
    const { ask, store } = await serve(t);

    assert.equal((await ask('GET', '/')).status, 200);
    assert.equal((await ask('GET', '/api/runs', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await ask('GET', '/api/runs', { headers: { Host: 'localhost.evil.example:4500' } })).status, 403);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main' }, headers: { 'X-Local-Actions': '' } })).status, 403);
    assert.equal(store.runs.length, 0);
    assert.match((await ask('GET', '/')).headers['content-security-policy'], /default-src 'self'/);
    assert.equal((await ask('GET', '/')).headers['access-control-allow-origin'], undefined);
});

test('no file outside the screen can be read', async (t) => {
    const { ask, runner } = await serve(t);
    const [{ number }] = await runner.requestByHand({ branch: 'main' });

    for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', `/api/runs/${number}/artifacts/..%2f..%2flocal-actions.sqlite`, `/api/runs/${number}/artifacts/%2e%2e/%2e%2e/local-actions.sqlite`]) {
        assert.equal((await ask('GET', path)).status, 404, path);
    }
});

test('runs are started, put first and taken out, and settings are checked', async (t) => {
    const { ask, runner } = await serve(t);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main' } })).status, 201);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: '--help' } })).status, 422);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main', file: '.github/workflows/nightly.yml' } })).status, 201);
    await ask('POST', '/api/runs/2/first');
    assert.deepEqual(runner.queue.map(({ number }) => number), [2, 1]);
    await ask('POST', '/api/runs/2/cancel');
    assert.deepEqual(runner.queue.map(({ number }) => number), [1]);

    assert.equal((await ask('POST', '/api/settings', { body: { jobs: 4, watch: ['main'] } })).status, 200);
    assert.equal(runner.budget.jobs, 4);

    for (const body of [{ jobs: 0 }, { jobs: '4' }, { cpuShare: 2 }, { watch: 'x' }, { other: 1 }, { jobs: 3, paused: 'yes' }]) {
        assert.equal((await ask('POST', '/api/settings', { body })).status, 422, JSON.stringify(body));
    }

    assert.equal(runner.budget.jobs, 4);
});

const noted = () => {
    const told = [];

    return { told, reporter: { send: async (run, expected) => told.push([run.file.split('/').at(-1), run.conclusion, expected.map((file) => file.split('/').at(-1)).sort()]) } };
};
const one = (on, more = '') => `on: ${on}\njobs: { x: { runs-on: ubuntu-latest, steps: [{ run: echo }] } }\n${more}`;

test('a workflow that broke with a push is a failed run, and the others still have to pass with it', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'Break it', { '.github/workflows/tests.yml': 'on: [push\njobs: {' , '.github/workflows/empty.yml': 'on: push\njobs: { a: }', '.github/workflows/calls.yml': 'on: push\njobs: { a: { uses: ./.github/workflows/tests.yml } }' });
    push('feature/y', 'Fine');
    await runner.look();
    const of = (branch) => store.runs.filter((run) => run.branch === branch).map(({ file, conclusion }) => `${file.split('/').at(-1)} ${conclusion}`).sort();

    assert.deepEqual(of('feature/x'), ['calls.yml failure', 'ci.yml null', 'empty.yml failure', 'only-here.yml null', 'tests.yml failure']);
    assert.ok(store.runs.find(({ branch }) => branch === 'feature/x').expected.includes('.github/workflows/tests.yml'));
    assert.equal(of('feature/y').length, 5);
});

test('every workflow of a pull request counts, also when it does not go to the default branch', async (t) => {
    const { told, reporter } = noted();
    const github = { openPulls: async () => [{ number: 4, branch: 'feature/x', base: 'develop', isFork: false }], web: '' };
    const { app, runner, push } = await setUp(t, { reporter, github });
    git(app, 'push', '--quiet', 'origin', 'main:develop');
    push('feature/x', 'Change', { '.github/workflows/dev.yml': one('{ pull_request: { branches: [develop] } }'), '.github/workflows/lint.yml': one('push') });
    await runner.look();
    await runner.sending;
    const lint = told.find(([file]) => file === 'lint.yml');

    assert.ok(lint[2].includes('dev.yml'), JSON.stringify(told));
});

test('on the default branch, what the changed files leave out is not waited for', async (t) => {
    const { told, reporter } = noted();
    const { runner, push } = await setUp(t, { reporter });
    push('main', 'Add', { '.github/workflows/web.yml': one('{ push: { paths: ["web/**"] } }'), '.github/workflows/docs.yml': one('{ push: { paths: ["docs/**"] } }') });
    await runner.look();
    push('main', 'Only docs', { 'docs/café.md': 'x' });
    await runner.look();
    await runner.sending;

    assert.deepEqual(told.at(-1)[2], ['ci.yml', 'docs.yml']);
    assert.ok(runner.queue.some(({ file, title }) => file.endsWith('docs.yml') && title === 'Only docs'));
});

test('"git fetch" does not run what others pushed, unless their branch was named', async (t) => {
    const { app, runner, store } = await setUp(t);
    const mate = join(app, '..', 'mate');
    git(join(app, '..'), 'clone', '--quiet', 'origin.git', 'mate');
    const theirs = (branch) => {
        git(mate, 'switch', '--quiet', '--create', branch);
        commit(mate, branch);
        git(mate, 'push', '--quiet', 'origin', branch);
        git(app, 'fetch', '--quiet');
    };
    theirs('mate/a');
    await runner.look();
    assert.equal(store.runs.length, 0);

    store.set('watch', ['mate/b']);
    theirs('mate/b');
    await runner.look();
    assert.equal(store.runs.length, 2);
});

test('looking at an old commit again leaves the newest one alone', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'Old');
    await runner.look();
    const old = store.runs.find(({ file }) => file.endsWith('ci.yml'));
    push('feature/x', 'New');
    await runner.look();
    await runner.rerun(old, false);

    assert.equal(store.runs.find(({ title, file }) => title === 'New' && file.endsWith('ci.yml')).status, 'queued');
});

test('what waits still waits after a stop, and an interrupted run is reported as such', async (t) => {
    const { told, reporter } = noted();
    const { runner, store } = await setUp(t, { reporter });
    runner.carryOut = () => assert.fail('nothing may start');
    const [run] = await runner.requestByHand({ branch: 'main' });
    await runner.stop();
    store.set('paused', false);
    runner.next();
    assert.equal(run.status, 'queued');

    Object.assign(run, { status: 'in_progress', startedAt: 1 });
    await runner.sending;
    told.length = 0;
    // Nothing was made in Docker, so nothing is asked of it.
    await runner.recover();
    await runner.sending;
    assert.deepEqual(told.map(([, conclusion]) => conclusion), ['cancelled']);
});

test('a report that did not arrive is sent again, and not for ever', async (t) => {
    let isAway = true;
    let tries = 0;
    const reporter = { send: async () => { tries++; if (isAway) throw new Error('away'); } };
    const { runner } = await setUp(t, { reporter });
    const [run] = await runner.requestByHand({ branch: 'main' });
    await runner.sending;
    assert.equal(run.report.state, 'failed');

    for (let index = 0; index < 20; index++) {
        runner.retryReports();
        await runner.sending;
    }

    assert.equal(tries, 10);
    isAway = false;
    run.report.tries = 1;
    runner.retryReports();
    await runner.sending;
    assert.equal(run.report.state, 'sent');
});

test('the screen keeps up while a job never stops writing', async (t) => {
    const { runner } = await setUp(t);
    const [run] = await runner.requestByHand({ branch: 'main' });
    await new Promise((done) => setTimeout(done, 20));
    let shown = 0;
    runner.on('run', () => shown++);

    for (let index = 0; index < 20; index++) {
        runner.changed(run);
        await new Promise((done) => setTimeout(done, 30));
    }

    assert.ok(shown >= 2 && shown <= 6, `shown ${shown} times`);
});

test('the server gives each run its addresses on GitHub, and saves neither', async (t) => {
    const { runner, store, governor } = await setUp(t);
    const app = createApp({ runner, store, governor, about: {} });
    const server = createServer((request, response) => app.handle(request, response));
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const api = `http://127.0.0.1:${server.address().port}/api/`;
    const events = await fetch(`${api}events`);
    const heard = events.body.pipeThrough(new TextDecoderStream()).getReader();
    t.after(async () => {
        await heard.cancel();
        server.close();
    });
    const ask = async (path, body) =>
        (await fetch(api + path, body ? { method: 'POST', headers: { 'x-local-actions': '1' }, body: JSON.stringify(body) } : {})).json();
    const web = 'https://github.example.com/acme/app';
    const urls = (run) => [run.commitUrl, run.pullUrl];

    // Stored while there was no remote, like a run from before this change.
    const [bare] = await ask('runs', { branch: 'main' });
    assert.ok(!('commitUrl' in bare) && !('pullUrl' in bare));

    runner.remote = { web, repository: 'acme/app' };
    const stored = store.runs.at(-1);
    const commit = `${web}/commit/${stored.headSha}`;
    assert.deepEqual(urls(await ask(`runs/${stored.number}`)), [commit, undefined]);
    stored.pull = 7;
    const both = [commit, `${web}/pull/7`];
    assert.deepEqual(urls(await ask(`runs/${stored.number}`)), both);
    assert.deepEqual(urls((await ask('runs')).find(({ number }) => number === stored.number)), both);
    assert.equal((await ask('runs', { branch: 'main' }))[0].commitUrl, commit);
    assert.equal((await ask(`runs/${stored.number}/rerun`, {})).commitUrl, commit);

    let text = '';
    runner.emit('run', stored);

    while (!text.includes(`"pullUrl":"${web}/pull/7"`)) {
        const { value, done } = await heard.read();
        assert.ok(!done);
        text += value;
    }

    assert.match(text, /"commitUrl":"https:\/\/github\.example\.com/);
    assert.ok(store.runs.every((run) => !('commitUrl' in run) && !('pullUrl' in run)));
});

const ofCi = '.github/workflows/ci.yml';
const end = (run, conclusion) => Object.assign(run, { status: conclusion ? 'completed' : 'in_progress', conclusion });

test('only what is missing is queued: a run that waits, runs, passed or failed counts, also the watcher made it', async (t) => {
    const { app, runner, store, push } = await setUp(t);
    push('feature/x', 'Change');
    await runner.look();
    const made = store.runs.length;
    const ask = async () => (await runner.requestByHand({ branch: 'feature/x', ifMissing: true })).map(({ number, already }) => [number, already]);
    const found = [...store.runs].reverse().map(({ number }) => [number, true]);

    for (const [status, conclusion] of [['queued', null], ['in_progress', null], ['completed', 'success'], ['completed', 'failure'], ['completed', 'skipped']]) {
        store.runs.forEach((run) => Object.assign(run, { status, conclusion }));
        assert.deepEqual((await ask()).sort(), found, `${status} ${conclusion}`);
    }

    // The base branch has moved since, and the event makes no difference either.
    git(app, 'switch', '--quiet', 'main');
    push('main', 'The base moves', { 'other.txt': 'x' });
    store.runs.forEach((run) => (run.event = 'push'));
    assert.deepEqual((await ask()).sort(), found);
    assert.equal(store.runs.length, made);
});

test('a cancelled or partial run does not count, nor one of an older commit', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'One');
    const ask = (more = {}) => runner.requestByHand({ branch: 'feature/x', ifMissing: true, ...more });
    await runner.requestByHand({ branch: 'feature/x', file: ofCi, jobs: ['a'] });
    const [only] = await ask({ file: ofCi });
    assert.equal(only.already, undefined);
    assert.equal(store.runs.length, 2, 'the partial one did not count, and only this workflow was looked at');

    const both = await ask();
    assert.deepEqual(both.map(({ already }) => already), [true, undefined], 'only the missing one is queued');

    end(store.find(only.number), 'cancelled');
    const [again] = await ask({ file: ofCi });
    assert.equal(again.already, undefined);

    // A later one was cancelled: the older one still counts.
    end(store.find(again.number), 'failure');
    const later = await runner.rerun(store.find(again.number), false);
    end(later, 'cancelled');
    assert.deepEqual((await ask({ file: ofCi })).map(({ number, already }) => [number, already]), [[again.number, true]]);

    push('feature/x', 'Two');
    assert.deepEqual((await ask()).map(({ already }) => already), [undefined, undefined]);
});

test('requests that overlap make one run per workflow', async (t) => {
    const byHand = (runner) => runner.requestByHand({ branch: 'feature/x', ifMissing: true });
    const orders = [
        [byHand, byHand],
        [(runner) => runner.look(), byHand],
        [byHand, (runner) => runner.look()],
    ];

    for (const [first, second] of orders) {
        const { runner, store, push } = await setUp(t);
        // The broken one is a run that has failed as soon as it is there.
        push('feature/x', 'Change', { '.github/workflows/bad.yml': 'jobs: [' });
        await Promise.all([first(runner), second(runner)]);

        assert.deepEqual(store.runs.map(({ file }) => file.split('/').at(-1)).sort(), ['bad.yml', 'ci.yml', 'only-here.yml']);
    }
});

test('the server takes "ifMissing" from the command, and only as true or false', async (t) => {
    const { ask, store } = await serve(t);
    const post = (more) => ask('POST', '/api/runs', { body: { branch: 'main', ...more } });
    const first = JSON.parse((await post({ ifMissing: true })).text);
    const again = JSON.parse((await post({ ifMissing: true })).text);

    assert.deepEqual(first.map(({ already }) => already), [undefined]);
    assert.deepEqual(again.map(({ number, already }) => [number, already]), [[first[0].number, true]]);

    for (const ifMissing of ['yes', 1, null]) {
        assert.equal((await post({ ifMissing })).status, 422, String(ifMissing));
    }

    assert.equal(store.runs.length, 1);
});

const named = (name) => `name: ${name}\non: pull_request\njobs: { z: { runs-on: ubuntu-latest, steps: [{ run: echo }] } }`;
const review = '.local-actions/workflows/local-claude-review.yml';

test('a workflow is looked for in the pull request, and the answer says when merging its base brings it', async (t) => {
    let pull;
    const github = { pull: async () => pull, openPulls: async () => [], web: '' };
    const { app, runner, store, push, ask } = await serve(t);
    runner.github = github;
    const sha = push('feature/x', 'Change', { '.github/workflows/mine.yml': named('mine') });
    git(app, 'switch', '--quiet', 'main');
    push('main', 'Review', { [review]: named('Claude review') });
    git(app, 'switch', '--quiet', '--create', 'release');
    push('release', 'For the release', { '.github/workflows/release.yml': named('release') });
    git(app, 'switch', '--quiet', '--create', 'newest', 'main');
    // The newest commit of all, so that it would be the one looked at without a branch.
    process.env.GIT_COMMITTER_DATE = '2090-01-01T00:00:00Z';
    commit(app, 'Newest', { '.github/workflows/third.yml': named('third') });
    delete process.env.GIT_COMMITTER_DATE;
    pull = { number: 12, branch: 'feature/x', sha, base: 'main', isFork: false };
    const post = (body) => ask('POST', '/api/runs', { body });
    const choices = async (query) => JSON.parse((await ask('GET', `/api/choices?${query}`)).text);
    const refused = async (body) => {
        const answer = await post(body);
        assert.equal(answer.status, 422);

        return JSON.parse(answer.text).message;
    };
    const files = async (query) => (await choices(query)).workflows.map(({ file }) => file.split('/').at(-1));

    assert.ok((await files('branch=')).includes('third.yml'));
    assert.deepEqual(await files('pull=12'), ['ci.yml', 'mine.yml', 'nightly.yml', 'only-here.yml']);

    const merge = `"feature/x" has no ${review}. Merge "main" into it.`;

    for (const file of ['local-claude-review.yml', 'local-claude-review', 'Claude review', review]) {
        assert.equal(await refused({ pull: 12, file }), merge);
        assert.equal(await refused({ branch: 'feature/x', file }), merge);
    }

    assert.match(await refused({ pull: 12, file: 'third' }), /no such workflow.*It has: .*mine\.yml/);
    assert.match(await refused({ pull: 12, file: 'release' }), /no such workflow/);
    assert.match(await refused({ branch: 'main', file: 'mine' }), /^There is no such workflow: "main" has no mine\. It has: /);
    pull.base = 'release';
    assert.equal(await refused({ pull: 12, file: 'release' }), '"feature/x" has no .github/workflows/release.yml. Merge "release" into it.');
    assert.equal(await refused({ branch: 'nope', file: 'ci' }), 'There is no branch "nope" here.');
    assert.equal(store.runs.length, 0);
    assert.equal((await post({ pull: 12, file: 'mine' })).status, 201);
    assert.deepEqual(queued(runner), [['mine.yml', 'pull_request', 'feature/x']]);

    for (const [change, why] of [[{ sha: 'f'.repeat(40) }, /not here yet/], [{ isFork: true }, /fork/]]) {
        pull = { number: 12, branch: 'feature/x', sha, base: 'main', isFork: false, ...change };
        assert.match(await refused({ pull: 12, file: 'ci' }), why);
        assert.match((await choices('pull=12')).message, why);
    }

    runner.github = null;
    assert.match((await choices('pull=12')).message, /up --github/);
    assert.match(await refused({ pull: 12, file: 'ci' }), /up --github/);
});
