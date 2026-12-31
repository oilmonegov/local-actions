import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainOf, readBlocks } from '../public/blocks.js';
import { brokenTests, explain, lastWord } from '../public/say.js';
import { isUnchecked } from './run.mjs';

/* What the command line answers: short enough for a terminal or an agent, and enough to repair what is broken. */

/** Every ending has its own number, so that "the checks failed" is never mistaken for "nothing was checked". */
export const exits = { passed: 0, failed: 1, usage: 2, running: 3, error: 4 };

/** How many lines of a failed step are told at once, and at most how many characters. */
const TAIL = 60;
const LONGEST = 8_000;

const words = { success: 'passed', failure: 'failed', in_progress: 'running' };

export function stateOf(one) {
    if (one.jobs && isUnchecked(one)) {
        return 'unchecked';
    }

    return one.held ? 'waiting' : (words[one.conclusion ?? one.status] ?? one.conclusion ?? one.status);
}

/** Skipped by its own conditions is fine. Skipped for want of a machine means that nobody looked. */
export const hasPassed = (run) => run.conclusion === 'success' || (run.conclusion === 'skipped' && !isUnchecked(run));

/** @param {object[]} runs all that was asked for */
export function exitOf(runs) {
    const finished = runs.filter(({ status }) => status === 'completed');

    // A failure is known also while another run still goes on.
    if (finished.some((run) => !hasPassed(run) && !isUnchecked(run))) {
        return exits.failed;
    }

    if (finished.length < runs.length) {
        return exits.running;
    }

    return finished.some(isUnchecked) ? exits.error : exits.passed;
}

const secondsOf = ({ startedAt, completedAt }) => (startedAt && completedAt ? Math.round((completedAt - startedAt) / 1000) : null);

/** Without what is empty, which only costs the reader. */
const filled = (thing) => Object.fromEntries(Object.entries(thing).filter(([, value]) => value !== null && value !== undefined && !(Array.isArray(value) && !value.length)));

export function shorten(lines, limit = LONGEST) {
    const kept = [];
    let size = 0;

    for (const line of lines.toReversed()) {
        size += line.length + 1;

        if (size > limit) {
            // One line may be longer than all that is allowed. Its end is better than nothing.
            return kept.length ? kept : [line.slice(-limit)];
        }

        kept.unshift(line);
    }

    return kept;
}

export const isFailed = ({ conclusion }) => conclusion === 'failure';

/** @param {(job: string, step: string, limit: number) => Promise<{text: string}[]>} readLog */
export async function problemsOf(run, readLog) {
    const problems = [];

    for (const job of run.jobs.filter(isFailed)) {
        for (const step of job.steps.filter(isFailed)) {
            const lines = await readLog(job.id, step.key, 400);
            const texts = lines.map(({ text }) => plainOf(text));
            const cause = explain(texts);
            problems.push(
                filled({
                    job: job.id,
                    step: step.key,
                    name: `${job.name}: ${step.name}`,
                    command: step.command,
                    summary: brokenTests(readBlocks(lines).blocks) ?? lastWord(texts),
                    cause: cause?.what,
                    todo: cause?.todo,
                    log: shorten(texts.slice(-TAIL)),
                }),
            );
        }
    }

    // What went wrong around the steps, like an action that could not be fetched.
    for (const { message } of (run.annotations ?? []).filter(({ level }) => level === 'error')) {
        const text = plainOf(message).slice(0, 1_000);

        if (!problems.some(({ log = [] }) => log.some((line) => line.includes(text.slice(0, 80))))) {
            const cause = explain([text]);
            problems.push(filled({ summary: text, cause: cause?.what, todo: cause?.todo }));
        }
    }

    return problems;
}

export const answerOf = (run, url, problems = []) =>
    filled({
        run: run.number,
        state: stateOf(run),
        // A run may be asked to stop and still pass or fail.
        reason: run.conclusion === 'cancelled' ? run.reason : undefined,
        workflow: run.workflow,
        file: run.file,
        branch: run.branch,
        commit: run.headSha,
        pull: run.pull,
        pullUrl: run.pullUrl,
        commitUrl: run.commitUrl,
        already: run.already,
        seconds: secondsOf(run),
        url: `${url.replace('127.0.0.1', 'localhost')}/#/runs/${run.number}`,
        jobs: run.jobs.map((job) => filled({ id: job.id, name: job.name, state: stateOf(job), seconds: secondsOf(job), waits: job.held })),
        problems,
    });

/** The same problems, to be read. */
export const problemsText = (number, problems) =>
    problems
        .map(({ job, step, name, command, summary, cause, todo, log }) =>
            [
                `\n${name ?? 'The run'}`,
                summary && `  ${summary}`,
                cause && `  Why: ${cause}`,
                todo && `  Do:  ${todo}`,
                command && `  It ran: ${command.trim().replaceAll('\n', '\n          ')}`,
                log && `  The end of its log:\n${log.map((line) => `    ${line}`).join('\n')}`,
                job && `  All of it: local-actions log ${number} --job ${job} --step ${step}`,
            ]
                .filter(Boolean)
                .join('\n'),
        )
        .join('\n');

export const guide = () => readFileSync(fileURLToPath(new URL('../docs/agents.md', import.meta.url)), 'utf8');

const START = '<!-- local-actions -->';
const END = '<!-- /local-actions -->';
const note = `${START}
## Checks run on this computer

This repository's GitHub Actions workflows run here with Local Actions. Commit your work, then:

\`\`\`sh
local-actions check --timeout 540
\`\`\`

It starts by itself. 0 is passed, 1 is failed (it says why), 3 is still running (it says how to go on), 4 is that nothing could be checked. Do not say that the checks pass without a 0. More: \`local-actions guide\`.
${END}`;

/**
 * Tells agents about it where they look by themselves. AGENTS.md is read by most of them. A CLAUDE.md or GEMINI.md that
 * is there goes before it, so it gets the note too, unless it already points to AGENTS.md.
 */
export function addNote(root) {
    const others = ['CLAUDE.md', 'GEMINI.md'].filter((file) => existsSync(join(root, file)) && !readFileSync(join(root, file), 'utf8').includes('AGENTS.md'));

    return ['AGENTS.md', ...others].filter((file) => {
        const path = join(root, file);
        const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
        const [from, to] = [before.indexOf(START), before.indexOf(END)];
        const after =
            from >= 0 && to > from
                ? before.slice(0, from) + note + before.slice(to + END.length)
                : `${before.trimEnd()}${before.trim() ? '\n\n' : ''}${note}\n`;

        if (after === before) {
            return false;
        }

        writeFileSync(path, after);

        return true;
    });
}
