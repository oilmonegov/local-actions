import { readFileSync } from 'node:fs';
import { isUnchecked } from './run.mjs';

/* What the team reads on GitHub about a run that happened here. */

const LONGEST = 48_000;
const TAIL = 40;

const marks = { success: '✅', failure: '❌', cancelled: '⏹️', skipped: '⏭️' };
const words = { success: 'passed', failure: 'failed', cancelled: 'was cancelled', skipped: 'had nothing to check' };

// eslint-disable-next-line no-control-regex
const plain = (text) => text.replace(/\u001b\[[\d;?]*[A-Za-z]/g, '');

const cell = (text) => String(text).replace(/[|\r\n]/g, ' ').replace(/[<>]/g, (one) => (one === '<' ? '&lt;' : '&gt;')).replaceAll('@', '@\u200b');

export function seconds(thing) {
    const all = Math.max(0, Math.round(((thing.completedAt ?? 0) - (thing.startedAt ?? 0)) / 1000));

    return all < 60 ? `${all}s` : `${Math.floor(all / 60)}m ${all % 60}s`;
}

export const contextOf = (run) => `local-actions/${run.workflow}`;

/** One line, for the tick beside the commit. */
export function headline(run) {
    if (run.status !== 'completed') {
        return run.status === 'queued' ? 'Waiting for its turn' : 'Running on a teammate’s computer';
    }

    const failed = run.jobs.filter(({ conclusion }) => conclusion === 'failure');
    const passed = run.jobs.filter(({ conclusion }) => conclusion === 'success');

    if (run.conclusion === 'failure') {
        return failed.length
            ? `${failed.length} of ${run.jobs.length} jobs failed: ${failed.map(({ name }) => name).join(', ')}`
            : 'The run could not finish';
    }

    if (run.conclusion === 'success') {
        const skipped = run.jobs.length - passed.length;

        return `${passed.length} ${passed.length === 1 ? 'job' : 'jobs'} passed in ${seconds(run)}${skipped ? `, ${skipped} skipped` : ''}`;
    }

    if (isUnchecked(run)) {
        return 'Not checked: it needs a macOS or Windows machine';
    }

    return run.conclusion === 'cancelled' ? 'Cancelled' : 'Nothing to check: every job was skipped';
}

/** A skipped run is a pass, as on GitHub: its conditions said so. One that found no machine is not. */
export const statusOf = (run) =>
    run.status !== 'completed'
        ? 'pending'
        : isUnchecked(run)
          ? 'error'
          : { success: 'success', skipped: 'success', failure: 'failure', cancelled: 'error' }[run.conclusion];

/** A fence longer than any in the text, so that a log cannot end it. */
function fenced(text) {
    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([found]) => found.length));
    const fence = '`'.repeat(longest + 1);

    return `${fence}text\n${text}\n${fence}`;
}

/** @param {(job: object, step: object, limit: number) => string[]} tailOf reads the end of a step's log */
export function markdown(run, tailOf, { version, act, architecture } = {}) {
    const parts = [
        `### ${marks[run.conclusion]} ${cell(run.workflow)} ${words[run.conclusion]}`,
        `${headline(run).replaceAll('@', '@\u200b')}. Commit \`${run.headSha.slice(0, 7)}\`${run.event === 'pull_request' ? `, merged into \`${run.base}\` at \`${run.baseSha.slice(0, 7)}\`` : ''}.`,
        [
            '| Job | Result | Time |',
            '| --- | --- | --- |',
            ...run.jobs.map(
                (job) =>
                    `| ${cell(job.name)} | ${marks[job.conclusion]} ${job.conclusion} | ${job.conclusion === 'skipped' ? '–' : seconds(job)} |`,
            ),
        ].join('\n'),
    ];

    for (const job of run.jobs.filter(({ conclusion }) => conclusion === 'failure')) {
        for (const step of job.steps.filter(({ conclusion }) => conclusion === 'failure')) {
            const tail = plain(tailOf(job, step, TAIL).join('\n')).slice(-6000).trim();
            parts.push(
                `<details open><summary><b>${cell(job.name)}</b>: ${cell(step.name)}</summary>\n\n${fenced(tail || 'This step wrote nothing.')}\n\n</details>`,
            );
        }
    }

    const notes = run.annotations.slice(0, 20);

    if (notes.length) {
        parts.push(
            `**Annotations**\n\n${notes.map(({ level, message }) => `- ${level}: ${cell(message).slice(0, 400)}`).join('\n')}`,
        );
    }

    const end = `<sub>Run ${run.number}${run.attemptOf ? `, a re-run of run ${run.attemptOf}` : ''}, on a teammate’s own computer (${[architecture, act && `act ${act}`, version && `Local Actions ${version}`].filter(Boolean).join(', ')}). It says what that computer found. GitHub did not run it again.</sub>`;
    const body = parts.join('\n\n');

    return `${body.length > LONGEST ? `${body.slice(0, LONGEST)}\n\nThe rest was cut off. The whole log is on the computer that ran it.` : body}\n\n${end}`;
}

/**
 * The one gate for merging: green only when the newest run of every workflow that this commit starts has passed.
 *
 * @param {string[]} expected the files of those workflows
 * @param {object[]} runs newest first
 */
export function gateOf(expected, runs) {
    const all = expected.map((file) => runs.find((run) => run.file === file && !run.partial));
    // GitHub runs these itself, and says so itself: they are its own workflows, for machines that are not here.
    const isLeft = (run) => run && isUnchecked(run) && run.file.startsWith('.github/');
    const newest = all.some((run) => !isLeft(run)) ? all.filter((run) => !isLeft(run)) : all;
    const left = all.length - newest.length;
    const passed = newest.filter((run) => run && statusOf(run) === 'success').length;
    const bad = newest.filter((run) => run && ['failure', 'error'].includes(statusOf(run)));

    if (bad.length) {
        return {
            state: 'failure',
            description: `Not passed: ${bad.map(({ workflow }) => workflow).join(', ')}`,
        };
    }

    return passed === newest.length
        ? {
              state: 'success',
              description: `${newest.length === 1 ? 'The workflow passed' : `All ${newest.length} workflows passed`}${left ? `, ${left} left to GitHub (not Linux)` : ''}`,
          }
        : { state: 'pending', description: `${passed} of ${newest.length} workflows passed` };
}

export class Reporter {
    constructor({ github, mode, store, about }) {
        Object.assign(this, { github, mode, store, about });
    }

    tail = (run) => (job, step, limit) =>
        this.store.readLines(run, job.id, step.key, { limit }).lines.map(({ text }) => text);

    text(run) {
        return markdown(run, this.tail(run), this.about);
    }

    /** Tells GitHub how a run stands. A run of some hand-picked jobs is never told as if it were the whole. */
    async send(run, expected) {
        if (run.partial) {
            throw new Error('Only some of its jobs were chosen, so it does not speak for the whole workflow.');
        }

        await this.github.setStatus(run.headSha, {
            state: statusOf(run),
            context: contextOf(run),
            description: headline(run),
        });
        await this.github.setStatus(run.headSha, {
            context: 'local-actions',
            ...gateOf(expected, this.store.runs.filter(({ headSha }) => headSha === run.headSha)),
        });

        if (run.status !== 'completed' || run.conclusion === 'cancelled') {
            return this.commitPage(run);
        }

        if (this.mode === 'check') {
            await this.github.dispatch({
                name: contextOf(run),
                head_sha: run.headSha,
                conclusion: run.conclusion,
                title: headline(run),
                summary: this.text(run),
                started_at: new Date(run.startedAt).toISOString(),
                completed_at: new Date(run.completedAt).toISOString(),
            });

            return this.commitPage(run);
        }

        const pulls = (await this.github.pullsOf(run.headSha)).filter(({ sha }) => sha === run.headSha);
        let page = this.commitPage(run);

        for (const { number } of pulls) {
            const comment = await this.github.writeComment(
                number,
                `<!-- local-actions:${run.file} -->`,
                this.text(run),
            );
            page = comment.html_url ?? page;
        }

        return page;
    }

    commitPage(run) {
        return `${this.github.web}/commit/${run.headSha}`;
    }
}

export const reportWorkflow = () =>
    readFileSync(new URL('../templates/local-actions-report.yml', import.meta.url), 'utf8');
