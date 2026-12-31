import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDER } from './config.mjs';

/* Starts and stops the container of one repository. Runs on the computer itself. */

export const home = fileURLToPath(new URL('..', import.meta.url));
export const { version } = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8'));

const LABEL = 'local-actions.instance';

/** Tells two installs with the same version number apart: made from the program files alone, not from where they are. */
export function markOf(folder) {
    const hash = createHash('sha256');
    const files = ['bin', 'lib', 'public']
        .flatMap((part) => readdirSync(join(folder, part), { recursive: true, withFileTypes: true }))
        // Not what a computer leaves behind, like .DS_Store, which npm does not install.
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
        .concat('server.mjs')
        .sort();

    for (const file of files) {
        const content = readFileSync(join(folder, file));
        hash.update(`${file}\0${content.length}\0`).update(content);
    }

    return hash.digest('hex').slice(0, 16);
}

export function docker(args, options = {}) {
    try {
        return execFileSync('docker', args, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            ...options,
        }).trim();
    } catch (error) {
        throw new Error(
            error.code === 'ENOENT'
                ? 'Docker is not installed. Get it from https://docs.docker.com/get-docker/'
                : (error.stderr?.toString().trim() || error.message),
        );
    }
}

/** Runs docker where the reader can see how far it is. */
function dockerAloud(args) {
    if (spawnSync('docker', args, { stdio: 'inherit' }).status !== 0) {
        throw new Error(`"docker ${args[0]}" did not work. The lines above say why.`);
    }
}

export function checkDocker() {
    try {
        docker(['version', '--format', '{{.Server.Version}}']);
    } catch (error) {
        throw new Error(
            error.message.startsWith('Docker is not installed')
                ? error.message
                : 'Docker is not running. Start it, and try again.',
        );
    }
}

const has = (image) => {
    try {
        docker(['image', 'inspect', '--format', '{{.Id}}', image]);

        return true;
    } catch {
        return false;
    }
};

/** What is known of this repository's container, or null when there is none. Never one that we did not make. */
export function findContainer({ container, id }, options) {
    let found;

    try {
        [found] = JSON.parse(docker(['container', 'inspect', container], options));
    } catch {
        return null;
    }

    if (found.Config.Labels?.[LABEL] !== id) {
        throw new Error(`There is a container "${container}" that Local Actions did not make. It is left alone.`);
    }

    const [bound] = found.NetworkSettings.Ports?.['4400/tcp'] ?? found.HostConfig.PortBindings?.['4400/tcp'] ?? [];

    return {
        isRunning: found.State.Running,
        port: Number(bound?.HostPort) || null,
        made: found.Config.Labels['local-actions.settings'],
    };
}

const isFree = (port) =>
    new Promise((answer) => {
        const server = createServer();
        server.once('error', () => answer(false));
        server.listen(port, '127.0.0.1', () => server.close(() => answer(true)));
    });

async function freePort(first, isExact) {
    for (let port = first; port < first + (isExact ? 1 : 50); port++) {
        if (await isFree(port)) {
            return port;
        }
    }

    throw new Error(isExact ? `Port ${first} is taken.` : `No port is free from ${first} on.`);
}

/** What somebody chose with "up", so that the next "up" need not be told again. Only choices, never a login. */
const choicesFile = (id) => join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'local-actions', `${id}.json`);

export function readChoices({ id }) {
    try {
        return JSON.parse(readFileSync(choicesFile(id), 'utf8'));
    } catch {
        return null;
    }
}

export function keepChoices({ id }, choices) {
    mkdirSync(dirname(choicesFile(id)), { recursive: true });
    writeFileSync(choicesFile(id), `${JSON.stringify(choices, null, 4)}\n`);
}

/** The image the jobs run in: fetched, or built from .local-actions/machine.Dockerfile or what the configuration names. */
function prepareMachine({ root, id }, given, say) {
    const usual = join(FOLDER, 'machine.Dockerfile');
    const config = { ...given, machine: given.machine ?? (existsSync(join(root, usual)) ? usual : null) };

    if (!config.machine) {
        if (!has(config.image)) {
            say(`Fetching the machine image ${config.image}. This is about 1 GB, once.`);
            dockerAloud(['pull', config.image]);
        }

        return config.image;
    }

    const isOwn = config.machine.includes('/') || /dockerfile/i.test(config.machine);
    const file = isOwn ? resolve(root, config.machine) : join(home, 'machines', `${config.machine}.Dockerfile`);

    if (!existsSync(file)) {
        throw new Error(isOwn ? `There is no ${file}.` : `There is no ready-made machine "${config.machine}".`);
    }

    const image = `local-actions-machine-${id}`;
    say('Building the machine image. The first time takes a few minutes.');
    dockerAloud([
        'build',
        '--tag', image,
        '--label', `${LABEL}=${id}`,
        '--file', file,
        ...Object.entries(config.machineArgs).flatMap(([name, value]) => ['--build-arg', `${name}=${value}`]),
        dirname(file),
    ]);

    return image;
}

export async function up(repository, config, { port: wantedPort, jobs, token, report, address, force, say }) {
    checkDocker();
    const { container, id, root, repo, gitFolder } = repository;
    const image = prepareMachine(repository, config, say);
    const secrets = join(root, FOLDER, 'secrets.env');
    const settings = { ...config, image, ...(jobs ? { jobs } : {}) };

    if (existsSync(secrets) && isTracked(root, secrets)) {
        throw new Error(`${FOLDER}/secrets.env is in git. Take it out ("git rm --cached"), and add it to .gitignore.`);
    }

    if (!has(`local-actions:${version}`)) {
        say('Building the runner, once.');
    }

    docker(['build', '--quiet', '--tag', `local-actions:${version}`, home], { stdio: ['ignore', 'pipe', 'pipe'] });

    const before = findContainer(repository);
    const environment = JSON.stringify({ config: settings, instance: { id, repo }, version, mark: markOf(home), report, address });
    const made = createHash('sha256')
        .update(environment + docker(['image', 'inspect', '--format', '{{.Id}}', `local-actions:${version}`]) + existsSync(secrets) + Boolean(token) + (wantedPort ?? ''))
        .digest('hex')
        .slice(0, 16);

    if (before?.isRunning && before.made === made) {
        startHostWatcher(id, before.port);

        return { url: `http://localhost:${before.port}`, isNew: false };
    }

    if (before?.isRunning && !force && (await isBusy(before.port))) {
        throw new Error('A run is going, and starting again would cancel it. Wait for it, or add --force.');
    }

    // Before anything is stopped: what works now is worth more than what may not start.
    if (wantedPort && wantedPort !== before?.port) {
        await freePort(wantedPort, true);
    }

    if (before) {
        docker(['stop', '--time', '15', container]);
        docker(['rm', container]);
    }

    const port = wantedPort
        ? await freePort(wantedPort, true)
        : await freePort(before?.port ?? config.port, false);

    docker(
        [
            'run', '--detach',
            '--name', container,
            '--label', `${LABEL}=${id}`,
            '--label', `local-actions.settings=${made}`,
            '--restart', 'unless-stopped',
            '--stop-timeout', '15',
            // This computer only: whoever reaches this screen can start programs on it.
            '--publish', `127.0.0.1:${port}:4400`,
            '--env', 'LOCAL_ACTIONS',
            ...(token ? ['--env', 'LOCAL_ACTIONS_TOKEN'] : []),
            '--volume', `${container}-data:/data`,
            // Jobs are containers of their own, which the runner starts through Docker. The jobs never get this socket.
            '--volume', '/var/run/docker.sock:/var/run/docker.sock',
            // Runs start from the commits in this repository, and cannot change it.
            '--volume', `${gitFolder}:/repo.git:ro`,
            ...(existsSync(secrets) ? ['--volume', `${secrets}:/secrets.env:ro`] : []),
            `local-actions:${version}`,
        ],
        // Not as arguments, which every program on this computer can read.
        { env: { ...process.env, LOCAL_ACTIONS: environment, ...(token ? { LOCAL_ACTIONS_TOKEN: token } : {}) } },
    );
    const url = `http://localhost:${port}`;
    await untilReady(`http://127.0.0.1:${port}`, container);
    startHostWatcher(id, port);

    return { url, isNew: true };
}

const isTracked = (root, file) =>
    spawnSync('git', ['ls-files', '--error-unmatch', file], { cwd: root, stdio: 'ignore' }).status === 0;

const isBusy = (port) =>
    fetch(`http://127.0.0.1:${port}/api/runs`)
        .then((response) => response.json())
        .then((runs) => runs.some(({ status }) => status === 'in_progress'))
        .catch(() => false);

async function untilReady(url, container) {
    for (let tries = 0; tries < 60; tries++) {
        const isReady = await fetch(`${url}/api/machine`).then(({ ok }) => ok, () => false);

        if (isReady) {
            return;
        }

        await new Promise((next) => setTimeout(next, 500));
    }

    const { stdout, stderr } = spawnSync('docker', ['logs', '--tail', '20', container], { encoding: 'utf8' });

    throw new Error(`The runner did not start.\n${stdout}${stderr}`);
}

export const watcherFile = (id) => join(tmpdir(), `local-actions-${id}.pid`);

/** The small program that tells the runner how warm and full this computer is. */
function startHostWatcher(id, port) {
    const child = spawn(process.execPath, [join(home, 'bin', 'watch-host.mjs'), id, String(port)], {
        detached: true,
        stdio: 'ignore',
        cwd: tmpdir(),
    });
    writeFileSync(watcherFile(id), String(child.pid));
    child.unref();
}

export function down({ container, id }) {
    checkDocker();
    const found = findContainer({ container, id });

    if (found) {
        docker(['stop', '--time', '15', container]);
        docker(['rm', container]);
    }

    return Boolean(found);
}

/** Removes everything of this repository's: its container, its runs and downloads, and the machine built for it. */
export function remove(repository) {
    down(repository);
    const { container, id } = repository;
    const own = new RegExp(`^${container}-(data|tools|cache-[a-z0-9-]+)$`);
    const volumes = docker(['volume', 'ls', '--quiet', '--filter', `name=${container}`])
        .split('\n')
        .filter((name) => own.test(name));
    volumes.forEach((name) => docker(['volume', 'rm', name]));

    if (has(`local-actions-machine-${id}`)) {
        docker(['image', 'rm', `local-actions-machine-${id}`]);
    }

    rmSync(choicesFile(id), { force: true });

    return volumes;
}
