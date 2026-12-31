#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { platform } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { addNote, answerOf, exitOf, exits, guide, problemsOf, problemsText, shorten } from '../lib/answer.mjs';
import { addCheck, listChecks } from '../lib/checks.mjs';
import { findRepository, isConfigured, isJobs, readConfig } from '../lib/config.mjs';
import { parseRemote } from '../lib/github.mjs';
import { plainOf } from '../public/blocks.js';
import { inLine, ordinal } from '../public/say.js';
import { workflowNamed } from '../lib/workflow.mjs';
import { down, findContainer, home, keepChoices, markOf, readChoices, remove, up, version } from '../lib/launch.mjs';

const usage = `Local Actions ${version}: your GitHub Actions workflows, on this computer.

Usage: local-actions [command]     (inside a git repository, or with --repo)

  up                    Start it, and show where the screen is. This is also what no command does.
      --watch <what>      What starts by itself: all, pulls, none, or branches (main,feature/x). Add pulls to a list for both (pulls,main)
      --jobs <n|auto>     The budget: how many jobs at once, and how many runs go together (2)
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
      --if-missing        Only the workflows with no run yet at this commit. A failed run counts as done, a cancelled one
                          does not. Answering 0 does not mean that the checks passed. Not with --job or --wait
  check [branch]        run --wait. It starts Local Actions if it is not on, and says what is wrong
      --timeout <s>       Wait at most this many seconds
  wait [run]            Go on waiting for a run
  show [run]            How a run stands, and what is wrong (the last of this branch if none is named)
  log [run]             The log of what failed. --job, --step, --lines <n>, --find <text>
  rerun <run>           Run it again. --failed: only what failed
  cancel <run>          Stop a run
  status                The last runs
      --json              For all of these: one JSON object on standard output
  report <run>          Tell GitHub about a run (--print only shows the text)
  pause, resume         Hold the queue, or let it go on
  add [check]           Copy a ready-made check into this repository. Without a name: which there are
  add agents            Tell AI agents about it in AGENTS.md
  guide                 How AI agents use it
  --help                This text
  --version             Which version this is, and which one runs for this repository. Warns when their code differs
  logs                  What the runner itself says
  down                  Stop it. Runs and downloads are kept
  remove                Stop it, and remove its runs and downloads (--yes to not be asked)
  --repo <path>         For every command: the repository in that folder, instead of the one you are in.
                        Follow-up commands, such as wait and log, need the same --repo from elsewhere

Answers: 0 passed, 1 failed, 2 wrong command, 3 still running, 4 nothing could be checked
`;

const say = (text) => console.error(text);

const { values: options, positionals } = (() => {
    try {
        return parseArgs({
            allowPositionals: true,
            allowNegative: true,
            options: {
                'if-missing': { type: 'boolean' },
                repo: { type: 'string' },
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
                timeout: { type: 'string' },
                json: { type: 'boolean' },
                step: { type: 'string' },
                lines: { type: 'string' },
                find: { type: 'string' },
                failed: { type: 'boolean' },
                print: { type: 'boolean' },
                yes: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
                version: { type: 'boolean', short: 'v' },
            },
        });
    } catch (error) {
        say(`${error.message}\n\n${usage}`);
        process.exit(exits.usage);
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

/** As if the command was started there, so that all that follows is about that repository. */
function enter(path) {
    // Git sets these for its hooks, and they would win over the folder.
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
        delete process.env[name];
    }

    try {
        // An empty path would mean the current folder.
        findRepository(path || '\0');
        process.chdir(path);
    } catch {
        throw new Error(`--repo "${path}" is not a folder in a git repository.`);
    }
}

function address(from) {
    const found = findContainer(from);

    if (!found?.isRunning) {
        throw new Error('It is not running for this repository. Start it with "local-actions up".');
    }

    return `http://127.0.0.1:${found.port}`;
}

async function ask(url, path, body, patience = 60_000) {
    const response = await fetch(`${url}/api/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'X-Local-Actions': '1', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(patience),
    });
    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message);
    }

    return data;
}

/** After the own version: the one of the runner for this repository. Whatever goes wrong here is no failure. */
async function compareRunner() {
    let found;

    try {
        // No runner to speak of: no repository, no Docker, or a container that is not ours.
        found = findContainer(repository(), { timeout: 5_000, killSignal: 'SIGKILL' });
    } catch {
        return;
    }

    if (!found?.isRunning) {
        return;
    }

    const running = await ask(`http://127.0.0.1:${found.port}`, 'machine', undefined, 5_000).catch(() => null);

    if (!running?.version) {
        say('The version that runs for this repository could not be read.');

        return;
    }

    console.log(`Running for this repository: ${running.version}`);

    const why =
        running.version !== version
            ? `The runner is version ${running.version}, and this command is version ${version}.`
            : !running.mark
              ? 'An older install started the runner, so its code cannot be compared with this one.'
              : running.mark !== markOf(home)
                ? 'The version number is the same, and the code is not.'
                : null;

    if (why) {
        say(`Warning: ${why} To start the runner from this install, run "local-actions up".`);
    }
}

async function start(print = (text) => console.log(text)) {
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
    const needsGitHub = report || isWithGitHub || watching === 'pulls' || (Array.isArray(watching) && watching.includes('pulls'));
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
    print(`${isNew ? 'Local Actions is on' : 'Local Actions is already on'} ${url}`);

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

/** Its address. It is started when it is not on, so that one command is enough. */
async function ready() {
    const from = repository();
    const found = findContainer(from);

    if (found?.isRunning) {
        return `http://127.0.0.1:${found.port}`;
    }

    say('Local Actions is not on yet. Starting it. The first time takes some minutes.');
    await start(say);

    return address(from);
}

const branchHere = () => {
    // Says so when this is no repository at all.
    repository();
    const branch = git('branch', '--show-current');

    if (!branch) {
        throw new Error('You are on no branch. Make one with "git switch -c <name>", or name a branch.');
    }

    return branch;
};

const tell = (answer) => options.json && console.log(JSON.stringify(answer, null, 2));

/** What is left out of a check, because only commits are checked. */
function uncommitted() {
    const isOther = argument && argument !== git('branch', '--show-current');

    return options.pull || isOther ? 0 : git('status', '--porcelain').split('\n').filter(Boolean).length;
}

async function run(isWaiting) {
    const pull = options.pull === undefined ? undefined : numberOf(options.pull);
    const branch = pull ? undefined : (argument ?? branchHere());
    const url = await ready();
    const left = uncommitted();

    if (left) {
        say(`Not checked: ${left} changed ${left === 1 ? 'file that is' : 'files that are'} not committed.`);
    }

    const file = options.workflow || options.job ? await findWorkflow(url, options.workflow, pull ? { pull } : { branch }) : null;
    const runs = await ask(url, 'runs', { ...(pull ? { pull } : { branch }), ...(file ? { file } : {}), ...(options.job ? { jobs: options.job } : {}), ...(options['if-missing'] ? { ifMissing: true } : {}) });

    if (!runs.length) {
        throw new Error('No workflow starts for this, so nothing was checked.');
    }

    if (!options.json) {
        const made = runs.filter(({ already }) => !already);

        if (!made.length) {
            console.log(`already queued, running or done for ${runs[0].headSha.slice(0, 7)}`);
        }

        made.forEach(({ number, workflow }) => console.log(`Run ${number} (${workflow}): ${url.replace('127.0.0.1', 'localhost')}/#/runs/${number}`));
    }

    if (isWaiting) {
        await waitFor(url, runs.map(({ number }) => number), left);
    } else {
        tell({ runs: runs.map((one) => answerOf(one, url)), uncommitted: left });
    }
}

/** Follows runs to their end, or until the time is up, and says what is wrong. */
async function waitFor(url, numbers, left = 0) {
    const until = options.timeout === undefined ? Infinity : Date.now() + numberOf(options.timeout) * 1000;
    const runs = await Promise.all(numbers.map((number) => follow(url, number, until)));
    const finished = runs.every(({ status }) => status === 'completed');
    const answers = await Promise.all(runs.map((one) => answerWith(url, one)));
    process.exitCode = exitOf(runs);
    tell({ passed: process.exitCode === exits.passed, finished, uncommitted: left, runs: answers });

    if (!options.json) {
        answers.filter(({ problems }) => problems).forEach(({ run: number, problems }) => console.log(problemsText(number, problems)));
    }

    if (!finished) {
        say(`Still running. Go on with: ${runs.filter(({ status }) => status !== 'completed').map(({ number }) => `local-actions wait ${number}`).join(' ; ')}`);
    }

    if (process.exitCode === exits.error) {
        say('Nothing was checked: these jobs need a machine that is not here, like macOS or Windows.');
    }
}

const readLog = (url, number) => async (job, step, limit) => (await ask(url, `runs/${number}/log?${new URLSearchParams({ job, step, limit })}`)).lines;

const answerWith = async (url, one) => answerOf(one, url, await problemsOf(one, readLog(url, one.number)));

function numberOf(text) {
    const number = Number(text);

    if (!Number.isInteger(number) || number < 1) {
        throw Object.assign(new Error(`"${text}" is not a whole number from 1.`), { exit: exits.usage });
    }

    return number;
}

function runNamed() {
    if (!argument) {
        throw Object.assign(new Error('Which run? "local-actions status" lists them.'), { exit: exits.usage });
    }

    return numberOf(argument);
}

/** The run that is named, or the last one of this branch. */
async function chosen(url) {
    if (argument) {
        return ask(url, `runs/${numberOf(argument)}`);
    }

    const branch = branchHere();
    const last = (await ask(url, 'runs')).filter((one) => one.branch === branch).sort((one, other) => other.number - one.number)[0];

    if (!last) {
        throw new Error(`No run of ${branch} yet. Start one with "local-actions check".`);
    }

    return ask(url, `runs/${last.number}`);
}

async function findWorkflow(url, name, of) {
    const { workflows } = await ask(url, `choices?${new URLSearchParams(of)}`);

    if (!name) {
        // A job says by itself which workflow it is in, when only one has it.
        const having = workflows.filter(({ jobs }) => options.job.every((job) => jobs.some(({ id, name: own }) => job === id || job === own)));

        if (having.length !== 1) {
            throw new Error(having.length ? `More than one workflow has that job. Add --workflow: ${having.map(({ file }) => file).join(', ')}.` : `No workflow has the job "${options.job.join('", "')}".`);
        }

        return having[0].file;
    }

    // When it is not there, the runner says why, and what to do.
    return workflowNamed(workflows, name)?.file ?? name;
}

async function follow(url, number, until) {
    const told = new Map();
    let failures = 0;
    const print = options.json ? say : (text) => console.log(text);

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
                    print(`  ${job.held ? marks.queued : marks[stateOf(job)]} ${job.name}${job.held ? ` ${state}` : ''}`);
                }
            }
        }

        if (found?.status === 'completed') {
            print(`${marks[found.conclusion]} Run ${number}, ${found.workflow} on ${found.branch}@${found.headSha.slice(0, 7)}: ${found.conclusion}`);

            return found;
        }

        if (found && Date.now() >= until) {
            return found;
        }

        await new Promise((resolve) => setTimeout(resolve, Math.max(100, Math.min(2_000, until - Date.now()))));
    }
}

const commands = {
    up: start,
    run: () => run(options.wait),
    check: () => run(true),
    async status() {
        const url = address(repository());
        const all = await ask(url, 'runs');
        const runs = all.slice(0, 15);

        if (options.json) {
            tell({ runs: runs.map((one) => answerOf(one, url)) });

            return;
        }

        const line = inLine(all).map(({ number }) => number);

        for (const one of runs) {
            console.log(
                `${marks[stateOf(one)]} ${String(one.number).padStart(4)}  ${one.workflow}  ${one.branch}@${one.headSha.slice(0, 7)}${one.status === 'queued' ? `  queued (${ordinal(line.indexOf(one.number) + 1)})` : ''}`,
            );
        }
    },
    async wait() {
        const url = address(repository());
        await waitFor(url, [(await chosen(url)).number]);
    },
    async show() {
        const url = address(repository());
        const one = await chosen(url);
        const answer = await answerWith(url, one);

        if (options.json) {
            tell(answer);

            return;
        }

        console.log(`${marks[stateOf(one)]} Run ${one.number}, ${one.workflow} on ${one.branch}@${one.headSha.slice(0, 7)}: ${[answer.state, answer.reason].filter(Boolean).join(', ')}`);
        [answer.url, answer.pullUrl, answer.commitUrl].filter(Boolean).forEach((address) => console.log(`  ${address}`));
        one.jobs.forEach((job) => console.log(`  ${job.held ? marks.queued : marks[stateOf(job)]} ${job.name}${job.held ? ` waits: ${job.held}` : ''}`));
        console.log(problemsText(one.number, answer.problems ?? []));
    },
    async log() {
        const url = address(repository());
        const one = await chosen(url);
        const limit = options.lines === undefined ? 200 : numberOf(options.lines);
        const wanted = options.find?.toLowerCase();
        const jobs = one.jobs.filter(({ id, name }) => !options.job || options.job.some((job) => job === id || job === name));

        if (!jobs.length) {
            throw new Error(`Run ${one.number} has no such job. It has: ${one.jobs.map(({ id }) => id).join(', ')}.`);
        }

        // Without a step: what is searched for is looked for in all of them, and else the ones that failed or run are shown.
        const steps = jobs.flatMap((job) => job.steps.map((step) => ({ job, step })));
        const found = options.step
            ? steps.filter(({ step }) => step.key === options.step || step.name === options.step)
            : steps.filter(({ step }) => (wanted || options.job ? step.lines > 0 : step.conclusion === 'failure' || step.status === 'in_progress'));
        const logs = [];

        for (const { job, step } of found) {
            const lines = (await readLog(url, one.number)(job.id, step.key, wanted ? 50_000 : limit)).map(({ text }) => plainOf(text));
            const kept = wanted ? lines.filter((line) => line.toLowerCase().includes(wanted)).slice(-limit) : lines;

            if (kept.length) {
                logs.push({ job: job.id, step: step.key, name: `${job.name}: ${step.name}`, lines: shorten(kept, 200_000) });
            }
        }

        if (options.json) {
            tell({ run: one.number, logs });
        } else if (logs.length) {
            logs.forEach(({ job, step, name, lines }) => console.log(`== ${name} (--job ${job} --step ${step})\n${lines.join('\n')}`));
        } else {
            const all = steps.filter(({ step }) => step.lines > 0).map(({ job, step }) => `  --job ${job.id} --step ${step.key}  ${step.name}`);
            say(wanted ? `"${options.find}" is not in the logs of run ${one.number}.` : `Which step?\n${all.join('\n')}`);
        }
    },
    async cancel() {
        const url = address(repository());
        const number = runNamed();
        await ask(url, `runs/${number}/cancel`, {});
        options.json ? tell({ cancelled: number }) : console.log(`Run ${number} is stopped.`);
    },
    async rerun() {
        const url = address(repository());
        const one = await ask(url, `runs/${runNamed()}/rerun`, { failedOnly: options.failed === true });

        if (options.wait) {
            await waitFor(url, [one.number]);

            return;
        }

        options.json ? tell({ runs: [answerOf(one, url)] }) : console.log(`Run ${one.number} (${one.workflow}): ${url.replace('127.0.0.1', 'localhost')}/#/runs/${one.number}`);
    },
    guide: () => console.log(guide()),
    async report() {
        const number = runNamed();
        const url = address(repository());

        if (options.print) {
            const response = await fetch(`${url}/api/runs/${number}/report`);
            const text = await response.text();

            if (!response.ok) {
                throw new Error(JSON.parse(text).message);
            }

            console.log(text);

            return;
        }

        const report = await ask(url, `runs/${number}/report`, {});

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
            console.log(`  ${'agents'.padEnd(18)}A note in AGENTS.md, so that AI agents know how to run the checks`);
            console.log(`  ${'github-report'.padEnd(18)}The small GitHub workflow that shows reports as checks ("report": "check").`);

            return;
        }

        if (argument === 'agents') {
            const files = addNote(repository().root);
            console.log(files.length ? `Wrote the note in ${files.join(' and ')}. Commit it, and every agent that works here knows.` : 'The note is there already.');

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
        if (options.repo !== undefined) {
            enter(options.repo);
        }

        console.log(version);
        await compareRunner();
    } else if (options.help || command === 'help') {
        console.log(usage);
    } else if (!commands[command]) {
        say(`There is no command "${command}".\n\n${usage}`);
        process.exitCode = exits.usage;
    } else if (options['if-missing'] && (command !== 'run' || options.job || options.wait)) {
        const why =
            command !== 'run'
                ? '--if-missing is only for "run".'
                : options.job
                  ? '--if-missing is about whole workflows, so it does not go with --job.'
                  : '--if-missing does not go with --wait: a run that is there already may have failed, and nothing new would be waited for.';
        throw Object.assign(new Error(why), { exit: exits.usage });
    } else {
        if (options.repo !== undefined) {
            enter(options.repo);
        }

        await commands[command]();
    }
} catch (error) {
    tell({ error: error.message });
    say(error.message);
    process.exitCode = error.exit ?? exits.error;
}
