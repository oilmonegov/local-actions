#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { platform } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { addCheck, listChecks } from '../lib/checks.mjs';
import { findRepository, isConfigured, isJobs, readConfig } from '../lib/config.mjs';
import { parseRemote } from '../lib/github.mjs';
import { down, findContainer, keepChoices, readChoices, remove, up, version } from '../lib/launch.mjs';

const usage = `Local Actions ${version}: your GitHub Actions workflows, on this computer.

Usage: local-actions [command]     (inside a git repository)

  up                    Start it, and show where the screen is. This is also what no command does.
      --watch <what>      What starts by itself: all, pulls, none, or branches (main,feature/x)
      --jobs <n|auto>     The budget: how many jobs at once (2)
      --github            Use your "gh" login, to find pull requests
      --report            The same, and tell GitHub how each run ends
                          Both are remembered. --no-report and --no-github turn them off
      --port <n>          Use this port
      --open              Open the screen
      --force             Start again even when a run is going
  run [branch]          Put a branch in the queue (this branch if none is named)
      --pull <n>          A pull request instead of a branch
      --workflow <file>   One workflow, like ci.yml
      --job <name>        Only this job, with what it needs. Can be given more than once
      --wait              Wait, and answer 0 only when all passed
  check [branch]        run --wait
  status                The last runs
  report <run>          Tell GitHub about a run (--print only shows the text)
  pause, resume         Hold the queue, or let it go on
  add [check]           Copy a ready-made check into this repository. Without a name: which there are
  logs                  What the runner itself says
  down                  Stop it. Runs and downloads are kept
  remove                Stop it, and remove its runs and downloads (--yes to not be asked)
`;

const say = (text) => console.error(text);

const { values: options, positionals } = (() => {
    try {
        return parseArgs({
            allowPositionals: true,
            allowNegative: true,
            options: {
                watch: { type: 'string' },
                jobs: { type: 'string' },
                github: { type: 'boolean' },
                report: { type: 'boolean' },
                port: { type: 'string' },
                open: { type: 'boolean' },
                force: { type: 'boolean' },
                pull: { type: 'string' },
                workflow: { type: 'string' },
                job: { type: 'string', multiple: true },
                wait: { type: 'boolean' },
                print: { type: 'boolean' },
                yes: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
                version: { type: 'boolean', short: 'v' },
            },
        });
    } catch (error) {
        say(`${error.message}\n\n${usage}`);
        process.exit(2);
    }
})();
const [command = 'up', argument] = positionals;

const git = (...args) => {
    const { status, stdout } = spawnSync('git', args, { encoding: 'utf8' });

    return status === 0 ? stdout.trim() : '';
};

const colour = (code, text) =>
    process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[${code}m${text}\u001b[0m` : text;
const marks = {
    success: colour(32, '✓'),
    failure: colour(31, '✗'),
    cancelled: colour(90, '■'),
    skipped: colour(90, '–'),
    queued: colour(33, '○'),
    in_progress: colour(34, '●'),
};
const stateOf = ({ status, conclusion }) => conclusion ?? status;

/** The login for this GitHub, and for no other: a login must never go to a site that did not give it. */
function token(host) {
    const isGitHub = host === 'github.com' || host.endsWith('.ghe.com');
    const { GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN } = process.env;
    const own = isGitHub ? (GH_TOKEN ?? GITHUB_TOKEN) : (GH_ENTERPRISE_TOKEN ?? GITHUB_ENTERPRISE_TOKEN);

    if (own) {
        return own;
    }

    try {
        return execFileSync('gh', ['auth', 'token', '--hostname', host], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        throw new Error(
            `This needs your login for ${host}. Install "gh" and run "gh auth login${host === 'github.com' ? '' : ` --hostname ${host}`}", or set ${isGitHub ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN'}.`,
        );
    }
}

async function question(text) {
    const reader = createInterface({ input: process.stdin, output: process.stderr });

    try {
        return (await reader.question(text)).trim();
    } finally {
        reader.close();
    }
}

function readWatch(text) {
    return { all: 'all', pulls: 'pulls', none: false }[text] ?? text.split(',').map((name) => name.trim()).filter(Boolean);
}

async function askWatch() {
    const branch = git('branch', '--show-current') || 'main';
    const answer = await question(
        `\nWhat should start checks by itself?\n  1  Every branch that is pushed\n  2  Only open pull requests (uses your "gh" login)\n  3  Only this branch (${branch})\n  4  Nothing: only what I start\nChoose 1 to 4 [1]: `,
    );

    // Undefined is what the configuration says, which is every branch.
    return { 2: 'pulls', 3: [branch], 4: false }[answer];
}

const repository = () => findRepository();

function address(from) {
    const found = findContainer(from);

    if (!found?.isRunning) {
        throw new Error('It is not running for this repository. Start it with "local-actions up".');
    }

    return `http://127.0.0.1:${found.port}`;
}

async function ask(url, path, body) {
    const response = await fetch(`${url}/api/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'X-Local-Actions': '1', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
    });
    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message);
    }

    return data;
}

async function start() {
    const from = repository();
    const config = readConfig(from.root);
    const jobs = options.jobs === 'auto' ? 'auto' : options.jobs ? Number(options.jobs) : undefined;
    const port = options.port ? Number(options.port) : undefined;

    if (jobs !== undefined && !isJobs(jobs)) {
        throw new Error('--jobs is "auto" or a whole number from 1.');
    }

    if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) {
        throw new Error('--port is a number from 1024 to 65535.');
    }

    const before = findContainer(from);
    const kept = readChoices(from);
    let watch = options.watch === undefined ? undefined : readWatch(options.watch);

    if (watch === undefined && !before && !kept && !isConfigured(from.root, 'watch') && process.stdin.isTTY) {
        watch = await askWatch();
    }

    // What was chosen on the screen since then goes before what was said here.
    const now = before?.isRunning ? await ask(`http://127.0.0.1:${before.port}`, 'machine').catch(() => null) : null;
    const watching = watch ?? now?.watch ?? kept?.watch ?? config.watch;
    const report = options.report ?? kept?.report ?? false;
    const isWithGitHub = options.github ?? kept?.github ?? false;
    const needsGitHub = report || isWithGitHub || watching === 'pulls';
    const remote = git('remote', 'get-url', 'origin');

    const site = parseRemote(remote, config.repository);

    if (needsGitHub && !site) {
        throw new Error('This repository has no "origin" on GitHub. Set "repository" in .local-actions/config.json.');
    }

    const { url, isNew } = await up(from, config, {
        port,
        jobs,
        token: needsGitHub ? token(site.host) : null,
        report,
        // Any login in the address stays out of the container.
        address: remote.replace(/^(https?:\/\/)[^@/]+@/, '$1'),
        force: options.force,
        say,
    });

    if (watch !== undefined || jobs !== undefined) {
        await ask(url.replace('localhost', '127.0.0.1'), 'settings', {
            ...(watch === undefined ? {} : { watch }),
            ...(jobs === undefined ? {} : { jobs }),
        });
    }

    keepChoices(from, { watch: watching, report, github: isWithGitHub });
    console.log(`${isNew ? 'Local Actions is on' : 'Local Actions is already on'} ${url}`);

    if (report) {
        say('Runs are reported to GitHub under your name. "up --no-report" ends that.');
    }

    if (options.open) {
        const [program, ...args] =
            platform() === 'darwin' ? ['open'] : platform() === 'win32' ? ['cmd', '/c', 'start'] : ['xdg-open'];
        spawn(program, [...args, url], { detached: true, stdio: 'ignore' })
            .on('error', () => {})
            .unref();
    }
}

async function run(isWaiting) {
    const url = address(repository());
    const file = options.workflow && (await findWorkflow(url, options.workflow));
    const pull = options.pull ? Number(options.pull) : undefined;
    const runs = await ask(url, 'runs', {
        ...(pull ? { pull } : { branch: argument ?? git('branch', '--show-current') }),
        ...(file ? { file } : {}),
        ...(options.job ? { jobs: options.job } : {}),
    });

    for (const { number, workflow } of runs) {
        console.log(`Run ${number} (${workflow}): ${url.replace('127.0.0.1', 'localhost')}/#/runs/${number}`);
    }

    if (isWaiting) {
        const passed = await Promise.all(runs.map(({ number }) => follow(url, number)));
        process.exitCode = passed.every(Boolean) ? 0 : 1;
    }
}

async function findWorkflow(url, name) {
    const branch = argument ?? git('branch', '--show-current');
    const { workflows } = await ask(url, `choices?branch=${encodeURIComponent(options.pull ? '' : branch)}`);
    const found = workflows.find(
        ({ file, name: own }) => [file, own, file.split('/').at(-1), file.split('/').at(-1).replace(/\.ya?ml$/, '')].includes(name),
    );

    if (!found) {
        throw new Error(`There is no workflow "${name}". There are: ${workflows.map(({ file }) => file).join(', ') || 'none'}.`);
    }

    return found.file;
}

async function follow(url, number) {
    const told = new Map();
    let failures = 0;

    while (true) {
        let found;

        try {
            found = await ask(url, `runs/${number}`);
            failures = 0;
        } catch (error) {
            if (++failures > 20) {
                throw error;
            }
        }

        for (const job of found?.jobs ?? []) {
            const state = job.held ? `waits: ${job.held}` : stateOf(job);

            if (told.get(job.id) !== state) {
                told.set(job.id, state);

                if (state !== 'queued') {
                    console.log(`  ${marks[stateOf(job)]} ${job.name}${job.held ? ` ${state}` : ''}`);
                }
            }
        }

        if (found?.status === 'completed') {
            console.log(
                `${marks[found.conclusion]} Run ${number}, ${found.workflow} on ${found.branch}@${found.headSha.slice(0, 7)}: ${found.conclusion}`,
            );

            // Skipped by its own conditions is fine. Skipped for want of a machine means that nobody looked.
            return found.conclusion === 'success' || (found.conclusion === 'skipped' && !found.jobs.some(({ unsupported }) => unsupported));
        }

        await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
}

const commands = {
    up: start,
    run: () => run(options.wait),
    check: () => run(true),
    async status() {
        const url = address(repository());

        for (const one of (await ask(url, 'runs')).slice(0, 15)) {
            console.log(
                `${marks[stateOf(one)]} ${String(one.number).padStart(4)}  ${one.workflow}  ${one.branch}@${one.headSha.slice(0, 7)}`,
            );
        }
    },
    async report() {
        if (!argument) {
            throw new Error('Which run? "local-actions status" lists them.');
        }

        const url = address(repository());

        if (options.print) {
            const response = await fetch(`${url}/api/runs/${Number(argument)}/report`);
            const text = await response.text();

            if (!response.ok) {
                throw new Error(JSON.parse(text).message);
            }

            console.log(text);

            return;
        }

        const report = await ask(url, `runs/${Number(argument)}/report`, {});

        if (report.state !== 'sent') {
            throw new Error(report.message);
        }

        console.log(`Reported: ${report.url}`);
    },
    async pause() {
        await ask(address(repository()), 'settings', { paused: true });
        console.log('The queue is held. What runs now goes on to its end.');
    },
    async resume() {
        await ask(address(repository()), 'settings', { paused: false });
        console.log('The queue goes on.');
    },
    add() {
        if (!argument) {
            listChecks().forEach(({ name, about }) => console.log(`  ${name.padEnd(18)}${about}`));
            console.log(`  ${'github-report'.padEnd(18)}The small GitHub workflow that shows reports as checks ("report": "check").`);

            return;
        }

        console.log(`Added ${addCheck(repository().root, argument)}. Commit it, and it runs with the others.`);
    },
    logs() {
        const from = repository();
        address(from);
        spawnSync('docker', ['logs', '--tail', '100', from.container], { stdio: 'inherit' });
    },
    down() {
        console.log(down(repository()) ? 'Stopped. Its runs are kept.' : 'It was not running.');
    },
    async remove() {
        const from = repository();

        if (!options.yes) {
            const answer = process.stdin.isTTY
                ? await question(`Remove Local Actions for ${from.repo}, with all its runs and downloads? [y/N] `)
                : '';

            if (!/^y(es)?$/i.test(answer)) {
                throw new Error('Nothing was removed. Add --yes to remove without being asked.');
            }
        }

        remove(from);
        console.log('Removed.');
    },
};

try {
    if (options.version) {
        console.log(version);
    } else if (options.help || command === 'help') {
        console.log(usage);
    } else if (!commands[command]) {
        say(`There is no command "${command}".\n\n${usage}`);
        process.exitCode = 2;
    } else {
        await commands[command]();
    }
} catch (error) {
    say(error.message);
    process.exitCode = 1;
}
