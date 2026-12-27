import { h } from './dom.js';
import { band } from './band.js';
import { graph, progressOf, triggerOf } from './graph.js';
import { icon, stateOf } from './icons.js';
import { source } from './runs.js';
import { detail, explain, lastWord, list, problemText, sayJob, verdict } from './say.js';
import { readColours, readLine } from './log.js';
import { size, spent } from './time.js';
import { tracks } from './tracks.js';

/* One run, and one job of it. */

const reports = { sent: 'Reported to GitHub', failed: 'Not reported' };

function head(run, machine, { onCancel, onRerun, onReport }, isSmall, ...children) {
    const failed = run.jobs.some((job) => ['failure', 'cancelled'].includes(job.conclusion));
    const button = (key, name, onclick, kind = '') =>
        h('button', { class: `button ${kind}`, type: 'button', 'data-key': key, onclick }, name);
    const canReport = machine?.github && !run.partial && run.status === 'completed' && run.conclusion !== 'cancelled';

    return band(
        run,
        {
            isSmall,
            title: h('h1', {}, verdict(run)),
            about: [h('strong', {}, run.title), ` ${source(run)}`],
            more: isSmall ? null : detail(run),
            note: reports[run.report?.state] ?? null,
            actions:
                run.status !== 'completed'
                    ? button('cancel', run.cancelling ? 'Stopping' : 'Cancel run', () => onCancel(run))
                    : [
                          button('all', 'Run again', () => onRerun(run, false), 'primary'),
                          failed && run.jobs.length > 1 ? button('failed', 'Only what failed', () => onRerun(run, true)) : null,
                          canReport ? button('report', run.report?.state === 'sent' ? 'Report again' : 'Report to GitHub', () => onReport(run)) : null,
                      ],
        },
        ...children,
    );
}

const coloured = (text) =>
    readColours(text).map(({ text: part, classes }) => (classes ? h('span', { class: classes }, part) : part));

const isShown = ({ kind }) => !['group', 'endgroup', 'debug'].includes(kind);

/** What went wrong, in words where we know them, how to try it, and the end of the log as it was written. */
function evidence(run, tails, base, { onCopy }) {
    const job = run.jobs.find(({ conclusion }) => conclusion === 'failure');
    const step = job?.steps?.find(({ conclusion }) => conclusion === 'failure');

    if (!step) {
        return null;
    }

    const lines = tails.get(`${run.number}/${job.id}/${step.key}`);
    const cause = lines ? explain(lines) : null;
    const said = run.annotations.find((one) => one.level === 'error' && one.job === job.id)?.message;
    const read = lines?.map(({ text }) => readLine(text)).filter(isShown);
    const plain = (read ?? []).map(({ text }) => readColours(text).map((part) => part.text).join(''));
    const command = step.command?.trim();
    const commandLines = command?.split('\n').filter((line) => line.trim()) ?? [];

    return h(
        'section',
        { class: 'evidence', 'data-key': 'evidence' },
        h(
            'header',
            {},
            h('h2', {}, 'What went wrong'),
            h('button', { class: 'button', type: 'button', onclick: () => onCopy(problemText(run, job, step, plain), 'Copied. Paste it to a colleague or an assistant.') }, 'Copy the problem'),
            h('a', { class: 'button', href: `${base}/jobs/${encodeURIComponent(job.id)}` }, 'Whole log'),
        ),
        h(
            'div',
            { class: 'why' },
            h('p', { class: 'cause' }, cause?.what ?? said ?? lastWord(plain) ?? `“${step.name}” ended with an error.`),
            cause ? h('p', {}, cause.todo) : null,
            command && !cause
                ? h(
                      'p',
                      { class: 'try' },
                      h('span', {}, 'Try it yourself:'),
                      h('code', { title: command }, commandLines.at(-1)),
                      h('button', { class: 'button small', type: 'button', onclick: () => onCopy(command, 'Copied the command.') }, commandLines.length > 1 ? `Copy all ${commandLines.length} lines` : 'Copy'),
                  )
                : null,
        ),
        h(
            'pre',
            { tabindex: '0', 'aria-label': 'The end of its log' },
            read ? read.map(({ kind, text }) => h('span', { class: `is-${kind}` }, coloured(text), '\n')) : 'Reading the log',
        ),
    );
}

/** The names and numbers of the machine, for who wants them. */
function facts(run, machine) {
    const all = {
        Workflow: `${run.workflow} (${run.file})`,
        'Started by': triggerOf(run),
        Branch: run.base ? `${run.branch}, merged into ${run.base}` : run.branch,
        Commit: run.headSha,
        Run: run.attemptOf ? `${run.number}, again after ${run.attemptOf}` : run.number,
        Started: run.startedAt ? new Date(run.startedAt).toLocaleString() : null,
        'Memory at most': run.jobs.some(({ peakMemory }) => peakMemory)
            ? list(run.jobs.filter(({ peakMemory }) => peakMemory).map(({ name, peakMemory }) => `${name} ${size(peakMemory)}`), 12)
            : null,
        Machine: machine?.image ? `${machine.image}, ${machine.architecture}` : null,
        Runner: machine ? `Local Actions ${machine.version}, act ${machine.act}` : null,
    };

    return h(
        'details',
        { class: 'facts', 'data-key': 'facts' },
        h('summary', {}, 'About this run'),
        h('dl', {}, Object.entries(all).filter(([, value]) => value).map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    );
}

const levels = { error: 'Went wrong', warning: 'Look at this', notice: 'Good to know' };

function notes(run) {
    return (
        run.annotations.length > 0 &&
        h(
            'section',
            { class: 'notes', 'data-key': 'notes' },
            h('h2', {}, 'What the jobs said'),
            h(
                'ul',
                {},
                run.annotations.map(({ level, message, job }) =>
                    h(
                        'li',
                        { class: `is-${level}` },
                        h('strong', {}, levels[level]),
                        h('p', {}, message),
                        job ? h('small', {}, run.jobs.find(({ id }) => id === job)?.name) : null,
                    ),
                ),
            ),
        )
    );
}

function artifacts(run) {
    return (
        run.artifacts.length > 0 &&
        h(
            'section',
            { class: 'notes', 'data-key': 'artifacts' },
            h('h2', {}, 'Files they made'),
            h(
                'ul',
                {},
                run.artifacts.map((name) =>
                    h(
                        'li',
                        {},
                        h(
                            'a',
                            {
                                href: `api/runs/${run.number}/artifacts/${name.split('/').map(encodeURIComponent).join('/')}`,
                                download: true,
                            },
                            name.split('/').at(-1),
                        ),
                    ),
                ),
            ),
        )
    );
}

export function runPage({ run, machine, tails, width, actions }) {
    const base = `#/runs/${run.number}`;
    const aside = [notes(run), artifacts(run)].filter(Boolean);

    return h(
        'div',
        { class: 'run', 'data-key': `run-${run.number}` },
        head(run, machine, actions, false, run.jobs.length ? graph(run, { base, width }) : null),
        h(
            'div',
            { class: 'page', 'data-key': 'page' },
            run.report?.state === 'failed' ? h('p', { class: 'offline', role: 'status' }, run.report.message) : null,
            evidence(run, tails, base, actions),
            h(
                'div',
                { class: `details${aside.length ? '' : ' alone'}`, 'data-key': 'details' },
                run.startedAt ? h('div', { 'data-key': 'time' }, h('h2', {}, 'Over time'), tracks(run, { base, isPlain: true })) : null,
                aside.length ? h('div', { 'data-key': 'aside' }, aside) : null,
            ),
            facts(run, machine),
        ),
    );
}

export function jobPage({ run, job, machine, actions }) {
    const base = `#/runs/${run.number}`;
    const state = stateOf(job);

    return h(
        'div',
        { class: 'run', 'data-key': `run-${run.number}` },
        head(run, machine, actions, true),
        h(
            'div',
            { class: 'page split', 'data-key': 'split' },
            h(
                'nav',
                { class: 'side', 'aria-label': 'This run' },
                h('a', { href: base }, 'All jobs'),
                run.jobs.map((one) =>
                    h(
                        'a',
                        {
                            'data-key': one.id,
                            href: `${base}/jobs/${encodeURIComponent(one.id)}`,
                            'aria-current': one.id === job.id ? 'page' : null,
                        },
                        icon(stateOf(one), 16),
                        h('span', { class: 'text' }, one.name),
                        h('span', { class: 'time' }, spent(one)),
                    ),
                ),
            ),
            h(
                'section',
                { class: 'console', 'data-key': `job-${job.id}` },
                h(
                    'header',
                    {},
                    h('h2', {}, job.name),
                    h(
                        'p',
                        {},
                        [sayJob(job), spent(job), job.peakMemory ? `${size(job.peakMemory)} of memory at most` : null]
                            .filter(Boolean)
                            .join(' · '),
                    ),
                    h('i', {
                        class: `bar is-${state}`,
                        'aria-hidden': 'true',
                        style: `--done:${progressOf(job, run.typical).toFixed(1)}%`,
                    }),
                ),
                job.steps.map((step) =>
                    h(
                        'details',
                        {
                            class: `step is-${stateOf(step)}`,
                            'data-key': step.key,
                            'data-step': step.key,
                            ontoggle: actions.onToggle,
                        },
                        h(
                            'summary',
                            {},
                            icon(stateOf(step), 16),
                            h('span', { class: 'text' }, step.name),
                            h('span', { class: 'time' }, spent(step)),
                        ),
                        h('div', { class: 'log', 'data-own': true, tabindex: '0', role: 'log', 'aria-label': `Log of ${step.name}`, 'aria-live': 'off' }),
                    ),
                ),
            ),
        ),
    );
}
