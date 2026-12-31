import { neededBy } from './graph.js';
import { stateOf } from './icons.js';
import { duration } from './time.js';
import { scheduleOf } from './tracks.js';

/*
 * What the screen says, in the words that somebody would use who looked over your shoulder. Names, commands and numbers
 * as the machine knows them stay one step away: in the log, in "About this run" and in the numbers of the computer.
 */

export const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** "a, b and c", or "a, b and 4 more". */
export function list(names, most = 3) {
    const shown = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names;

    return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

const tools = { node: 'Node.js', php: 'PHP', python: 'Python', go: 'Go', java: 'Java', dotnet: '.NET', ruby: 'Ruby', bun: 'Bun', deno: 'Deno', pnpm: 'pnpm', uv: 'uv' };

const actions = [
    [/actions\/checkout/, 'Getting the code'],
    [/\/setup-(\w+)/, (tool) => `Setting up ${tools[tool] ?? tool}`],
    [/actions\/cache/, 'Looking for saved files'],
    [/upload-artifact/, 'Keeping the files it made'],
    [/download-artifact/, 'Getting the files of an earlier job'],
];
const commands = [
    [/^(npm (ci|i|install)|pnpm i|yarn( install)?$|bun i|composer (install|update)|pip install|bundle install|go mod download|poetry install|uv sync)/, 'Installing packages'],
];

/** What a step does, for the overview. A step that its author named keeps that name. */
export function sayStep({ name }) {
    if (name === 'Set up job') {
        return 'Getting ready';
    }

    if (name === 'Complete job') {
        return 'Finishing';
    }

    const run = /^(?:Post )?Run (.*)$/s.exec(name)?.[1];

    if (!run) {
        return name;
    }

    if (name.startsWith('Post ')) {
        return 'Cleaning up';
    }

    for (const [pattern, words] of [...actions, ...commands]) {
        const found = pattern.exec(run);

        if (found) {
            return typeof words === 'string' ? words : words(found[1]);
        }
    }

    return `Running ${run.split('\n')[0]}`;
}

/** How far a run is, as a part of one: from the times before, or else from the jobs that are done. */
export function progressOf(run, now = Date.now()) {
    if (run.status !== 'in_progress' || !run.startedAt || !run.jobs.length) {
        return run.status === 'completed' ? 1 : 0;
    }

    const { from, jobs } = scheduleOf(run, now);
    const isKnown = jobs.every(({ job, ghost }) => job.status === 'completed' || ghost);
    const last = Math.max(now, ...jobs.map(({ ghost }) => ghost?.[1] ?? 0));

    return Math.min(0.97, isKnown && last > from ? (now - from) / (last - from) : jobs.filter(({ job }) => job.status === 'completed').length / jobs.length);
}

/** What a job is doing now, or how it ended. */
export function sayJob(job) {
    const state = stateOf(job);

    if (state === 'held') {
        return job.held;
    }

    const step = job.steps?.find(({ status, conclusion }) =>
        state === 'in_progress' ? status === 'in_progress' : state === 'failure' && conclusion === 'failure',
    );

    return {
        queued: 'Waits for the jobs before it',
        in_progress: step ? sayStep(step) : 'Getting ready',
        success: 'Passed',
        failure: step ? `Failed at “${step.name}”` : 'Failed',
        cancelled: 'Stopped before the end',
        skipped: 'Did not run',
    }[state];
}

/** About how long it still takes. Only said when every job has run here before. */
export function left(run, now = Date.now()) {
    if (run.status !== 'in_progress' || !run.startedAt || !run.jobs.length) {
        return null;
    }

    const { jobs } = scheduleOf(run, now);
    const open = jobs.filter(({ job }) => job.status !== 'completed');

    if (!open.length || open.some(({ ghost }) => !ghost)) {
        return null;
    }

    const minutes = Math.round((Math.max(...open.map(({ ghost }) => ghost[1])) - now) / 60_000);

    return minutes < 1 ? 'less than a minute left' : `about ${plural(minutes, 'minute')} left`;
}

const isLate = (run, now) =>
    run.jobs.some((job) => {
        const usual = run.typical?.[job.id];

        return stateOf(job) === 'in_progress' && usual && now - job.startedAt > Math.max(usual * 1.5, usual + 30_000);
    });

const those = (run, state) => run.jobs.filter((job) => stateOf(job) === state);
const names = (jobs) => list(jobs.map(({ name }) => name));

/** The answer to "how is it going?", in one line. */
export function verdict(run, now = Date.now()) {
    const { jobs } = run;
    const failed = those(run, 'failure');
    const passed = those(run, 'success');
    const whatFailed = failed.length === 1 ? `${failed[0].name} failed` : `${failed.length} of ${jobs.length} jobs failed`;

    if (run.status === 'queued') {
        return 'Waiting its turn';
    }

    if (run.status === 'completed') {
        return {
            success: passed.length === 1 ? `${passed[0].name} passed` : passed.length ? `All ${passed.length} jobs passed` : 'There was nothing to do',
            failure: failed.length ? whatFailed : 'It could not finish',
            cancelled: 'Stopped before the end',
            skipped: 'There was nothing to do',
        }[run.conclusion];
    }

    if (failed.length) {
        return `${whatFailed}, the rest goes on`;
    }

    if (!those(run, 'in_progress').length) {
        return those(run, 'held').length ? 'Ready, but waiting for room' : 'Getting ready';
    }

    if (isLate(run, now)) {
        return 'Taking longer than usual';
    }

    return `Going well, ${left(run, now) ?? `${jobs.filter(({ status }) => status === 'completed').length} of ${jobs.length} done`}`;
}

/** One or two sentences more: who is busy, who waits and why, what the end means. */
export function detail(run) {
    const going = those(run, 'in_progress');
    const held = those(run, 'held');
    const failed = those(run, 'failure');
    const passed = those(run, 'success');
    const skipped = those(run, 'skipped');
    const not = skipped.length ? `${names(skipped)} did not run.` : null;
    const parts = [];

    if (run.status === 'queued') {
        return 'It starts when the runs before it are done.';
    }

    if (run.status === 'in_progress') {
        if (going.length) {
            parts.push(`${names(going)} ${going.length === 1 ? 'is' : 'are'} busy.`);
        }

        if (held.length) {
            parts.push(`${names(held)} ${held.length === 1 ? 'waits' : 'wait'}: ${lower(held[0].held)}`);
        }

        return parts.join(' ') || null;
    }

    if (run.conclusion === 'failure' && failed.length) {
        const step = failed[0].steps?.find(({ conclusion }) => conclusion === 'failure');

        if (failed.length > 1) {
            parts.push(`${names(failed)} broke.`);
        } else if (step) {
            parts.push(`It broke at “${step.name}”.`);
        }

        if (passed.length) {
            parts.push(passed.length === 1 ? `${passed[0].name} passed.` : `The other ${passed.length} passed.`);
        }

        // What needed the failed job, and so never started.
        const because = skipped.filter((job) => neededBy(job, run.jobs).some((one) => failed.includes(one)));
        const others = skipped.filter((job) => !because.includes(job));
        parts.push(because.length ? `${names(because)} did not run because of it.` : null, others.length ? `${names(others)} did not run.` : null);

        return parts.filter(Boolean).join(' ');
    }

    if (run.conclusion === 'cancelled') {
        return [passed.length ? `${names(passed)} had passed by then.` : null, 'A newer commit on the branch stops a run too.'].filter(Boolean).join(' ');
    }

    return [run.partial ? 'Only the jobs you chose were run.' : null, not].filter(Boolean).join(' ') || null;
}

const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/** The queued runs, the next to start first. */
export const inLine = (runs) => runs.filter(({ status }) => status === 'queued').sort((one, other) => one.place - other.place || one.number - other.number);

/** 1st, 2nd, 3rd, 4th, and 11th, 12th, 13th. */
export const ordinal = (number) => `${number}${([11, 12, 13].includes(number % 100) ? null : ['st', 'nd', 'rd'][(number % 10) - 1]) ?? 'th'}`;

const TURN = 'Waits for its turn.';

/** The held job to name: one that says why. "Waits for its turn." does not, so another running run may have to. */
function heldBack(blockers, running) {
    const held = (runs) => runs.flatMap(({ number, jobs }) => jobs.filter(({ status, held }) => status !== 'completed' && held).map(({ held }) => ({ number, held })));
    const says = ({ held }) => held !== TURN;

    return held(blockers).find(says) ?? (held(blockers).length ? held(running).find(says) : undefined);
}

/** How many runs may go together: as many as the jobs of the budget. "auto" takes the highest number the screen offers. */
export const mostRuns = (jobs) => (jobs === 'auto' ? 4 : jobs);

/** Why a queued run waits, from what Runner.next() looks at. */
export function whyQueued(run, runs, machine) {
    if (machine?.paused) {
        return 'The queue is on hold.';
    }

    const running = runs.filter(({ status }) => status === 'in_progress').sort((one, other) => one.number - other.number);
    const same = running.find(({ file, branch, builds }) => file === run.file && (branch === run.branch || builds || run.builds));
    const most = mostRuns(machine?.budget.jobs ?? 2);

    if (!same && running.length < most) {
        return 'It is about to start.';
    }

    const full = most === 1 ? 'One run goes at a time.' : `${most} runs go at a time.`;
    const reason = same ? `Run ${same.number} of the same workflow${same.branch === run.branch ? ' and branch' : ''} is running.` : full;
    const found = heldBack(same ? [same] : running, running);

    return found ? `${reason} Run ${found.number} waits: ${lower(found.held)}` : reason;
}

/** What often goes wrong here, and what to do about it. Only for what the log says beyond doubt. */
const causes = [
    [/port is already allocated|address already in use|ports are not available/i, 'A port that it needs is taken on this computer.', 'Stop what uses it. Or let the service choose one: write “6379” in place of “6379:6379”.'],
    [/exitcode '137'|OOMKilled|JavaScript heap out of memory|Allowed memory size of \d+ bytes exhausted|Cannot allocate memory/i, 'It ran out of memory.', 'Raise the memory under Settings, or run fewer jobs at once.'],
    [/no space left on device/i, 'The disk is full.', 'Make room in Docker, for example with “docker system prune”. Look first at what that would remove.'],
    [/Cannot connect to the Docker daemon|docker: (command )?not found/i, 'The job wanted to use Docker.', 'Jobs do not get Docker here, for your safety. Let GitHub run this one.'],
    [/no matching manifest for linux\/arm64|exec format error/i, 'It needs an Intel machine, and this computer has an ARM one.', 'Use an image that is made for both, or let GitHub run this one.'],
    [/Bad credentials|HTTP 401|Input required and not supplied: (github-)?token/i, 'It needs a token or a secret.', 'Jobs get none here unless you put them in .local-actions/secrets.env.'],
    [/(?:\bsh: |bash: |line )(?:line )?(?:\d+: )?([\w.-]+): (?:command )?not found|^([\w.-]+): command not found/m, (tool) => `The machine has no “${tool}”.`, 'GitHub has more tools ready than this machine. Install it in a step, or put it in .local-actions/machine.Dockerfile.'],
    [/ENOTFOUND|EAI_AGAIN|Could not resolve host|Temporary failure in name resolution|ETIMEDOUT|Resolving timed out|Connect(ion)? ?Timeout ?Error|dial tcp .*i\/o timeout/i, 'It could not reach the internet.', 'See if you are online, and run it again.'],
];

/** @returns {{what: string, todo: string} | null} */
export function explain(lines) {
    const text = lines.map((line) => line.text ?? line).join('\n');

    for (const [pattern, what, todo] of causes) {
        const found = pattern.exec(text);

        if (found) {
            return { what: typeof what === 'string' ? what : what(found.slice(1).find(Boolean)), todo };
        }
    }

    return null;
}

/** The line in which a tool sums up what is wrong, in its own words, or null. */
export function lastWord(texts) {
    const found = texts.findLast(
        (text) =>
            /\b(errors?|fail(ed|ures?|s)?|findings?|found|violations?|problems?|vulnerabilit(y|ies)|expected)\b/i.test(text) &&
            /[a-z]{3}/i.test(text) &&
            !/^exitcode|^(?:expected|actual): .*,$|[│├└┌┃╭╰]|[═─]{2}|\b(0|no) (errors?|fail(ed|ures?)?|findings?|problems?|violations?|vulnerabilities)\b/i.test(text.trim()),
    );

    return found && found.trim().length <= 160 ? found.trim() : null;
}

/** The tests that broke, by the parts of a log. A runner often names them twice. */
export function brokenTests(blocks) {
    const names = new Set(blocks.flatMap(({ kind, items }) => (kind === 'tests' ? items.filter(({ state }) => state === 'failure').map(({ name }) => name) : [])));

    return names.size === 0 ? null : names.size === 1 ? `“${[...names][0]}” failed.` : `${names.size} tests failed.`;
}

/** How the computer is doing, and what that means for the jobs. */
export function sayComputer({ docker, host, paused }) {
    const free = docker.memoryFree / docker.memoryTotal;

    if (paused) {
        return 'The queue is on hold. Nothing new starts.';
    }

    if (host?.heat >= 3) {
        return 'Your computer is very hot. New jobs wait until it has cooled down.';
    }

    if (host?.heat >= 2) {
        return 'Your computer is hot, so the jobs go slower.';
    }

    if (host?.isShort || free < 0.15) {
        return 'Your computer is short of memory, so fewer jobs go at once.';
    }

    return `Your computer is ${host?.heat === 1 ? 'warm' : 'fine'}, ${docker.busy > 0.75 ? 'and working hard' : 'with room to spare'}.`;
}

/** Everything somebody needs to help: for a colleague, an issue or an assistant. */
export function problemText(run, job, step, lines) {
    return [
        `${job.name} failed at “${step.name}” in ${run.workflow} (${run.file}).`,
        `Commit ${run.headSha.slice(0, 10)} on ${run.branch}: ${run.title}`,
        step.command ? `\nIt ran:\n${step.command}` : null,
        `\nThe end of its log:\n${lines.join('\n')}`,
        `\nIt ran on this computer with Local Actions, in ${duration(job.startedAt, job.completedAt)}.`,
    ]
        .filter(Boolean)
        .join('\n');
}
