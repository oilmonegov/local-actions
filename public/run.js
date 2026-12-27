import { h } from './dom.js';
import { graph, progressOf } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { meta, reportMark } from './runs.js';
import { readColours, readLine } from './log.js';
import { size, spent } from './time.js';

/* One run, and one job of it. */

function head(run, machine, { onCancel, onRerun, onReport }) {
    const failed = run.jobs.some((job) => ['failure', 'cancelled'].includes(job.conclusion));
    const button = (key, name, onclick, kind = '') =>
        h('button', { class: `button ${kind}`, type: 'button', 'data-key': key, onclick }, name);

    return h(
        'header',
        { class: 'head' },
        icon(stateOf(run), 40),
        h(
            'div',
            { class: 'text' },
            h('h1', {}, run.title),
            h(
                'p',
                {},
                h('span', { class: 'word' }, words[stateOf(run)]),
                ` · ${meta(run)} · `,
                h('span', { class: 'mono' }, run.branch),
                run.base ? [' into ', h('span', { class: 'mono' }, run.base)] : null,
                ' · ',
                h('span', { class: 'mono' }, run.headSha.slice(0, 7)),
                run.attemptOf ? [' · again after ', h('a', { href: `#/runs/${run.attemptOf}` }, `run ${run.attemptOf}`)] : null,
            ),
        ),
        h('strong', { class: 'clock' }, spent(run)),
        h(
            'div',
            { class: 'actions' },
            run.status !== 'completed'
                ? button('cancel', run.cancelling ? 'Stopping' : 'Cancel run', () => onCancel(run))
                : [
                      reportMark(run),
                      machine?.github && !run.partial && run.conclusion !== 'cancelled'
                          ? button('report', run.report?.state === 'sent' ? 'Report again' : 'Report to GitHub', () => onReport(run))
                          : null,
                      failed && run.jobs.length > 1 ? button('failed', 'Re-run failed jobs', () => onRerun(run, true)) : null,
                      button('all', 'Re-run', () => onRerun(run, false), 'primary'),
                  ],
        ),
    );
}

const coloured = (text) =>
    readColours(text).map(({ text: part, classes }) => (classes ? h('span', { class: classes }, part) : part));

/** The end of the log of what failed, without having to look for it. */
function evidence(run, tails, base) {
    const job = run.jobs.find(({ conclusion }) => conclusion === 'failure');
    const step = job?.steps?.find(({ conclusion }) => conclusion === 'failure');

    if (!step) {
        return null;
    }

    const lines = tails.get(`${run.number}/${job.id}/${step.key}`);

    return h(
        'section',
        { class: 'evidence', 'data-key': 'evidence' },
        h(
            'header',
            {},
            h('div', { class: 'text' }, h('h2', {}, `${job.name} failed`), h('p', {}, `In the step “${step.name}”`)),
            h('a', { class: 'button', href: `${base}/jobs/${job.id}` }, 'Whole log'),
        ),
        h(
            'pre',
            { tabindex: '0', 'aria-label': 'The end of its log' },
            lines
                ? lines
                      .map(({ text }) => readLine(text))
                      .filter(({ kind }) => !['endgroup', 'debug'].includes(kind))
                      .map(({ kind, text }) => h('span', { class: `is-${kind}` }, coloured(text), '\n'))
                : 'Reading the log',
        ),
    );
}

/** When each job went, so that what ran side by side and what waited can be seen. */
function timeline(run, base) {
    const from = run.startedAt;
    const to = run.completedAt ?? Date.now();
    const whole = Math.max(1, to - from);
    const at = (time) => `${(Math.max(0, Math.min(1, (time - from) / whole)) * 100).toFixed(2)}%`;

    return h(
        'section',
        { class: 'timeline', 'data-key': 'timeline' },
        h('h2', {}, 'Time'),
        h(
            'ul',
            {},
            run.jobs.map((job) => {
                const isDrawn = from && job.startedAt && job.conclusion !== 'skipped' && !job.held;

                return h(
                    'li',
                    { 'data-key': job.id, class: `is-${stateOf(job)}` },
                    icon(stateOf(job), 16),
                    h('a', { href: `${base}/jobs/${job.id}` }, job.name),
                    h(
                        'span',
                        { class: 'track', 'aria-hidden': 'true' },
                        isDrawn
                            ? h('i', { style: `left:${at(job.startedAt)};right:calc(100% - ${at(job.completedAt ?? to)})` })
                            : null,
                    ),
                    h('small', { class: 'memory' }, job.peakMemory ? size(job.peakMemory) : ''),
                    h('span', { class: 'time' }, spent(job) || words[stateOf(job)]),
                );
            }),
        ),
    );
}

const levels = { error: 'Error', warning: 'Warning', notice: 'Notice' };

function notes(run) {
    return (
        run.annotations.length > 0 &&
        h(
            'section',
            { class: 'notes', 'data-key': 'notes' },
            h('h2', {}, 'Annotations'),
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
            h('h2', {}, 'Artifacts'),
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

    return h(
        'div',
        { class: `page run is-${stateOf(run)}`, 'data-key': `run-${run.number}` },
        head(run, machine, actions),
        run.report?.state === 'failed' ? h('p', { class: 'offline', role: 'status' }, run.report.message) : null,
        run.jobs.length ? graph(run, { base, width }) : null,
        evidence(run, tails, base),
        h(
            'div',
            { class: 'details', 'data-key': 'details' },
            run.jobs.length ? timeline(run, base) : null,
            h('div', {}, notes(run), artifacts(run)),
        ),
    );
}

export function jobPage({ run, job, machine, actions }) {
    const base = `#/runs/${run.number}`;
    const state = stateOf(job);

    return h(
        'div',
        { class: `page run is-${stateOf(run)}`, 'data-key': `run-${run.number}` },
        head(run, machine, actions),
        h(
            'div',
            { class: 'split', 'data-key': 'split' },
            h(
                'nav',
                { class: 'side', 'aria-label': 'This run' },
                h('a', { href: base }, 'All jobs'),
                run.jobs.map((one) =>
                    h(
                        'a',
                        {
                            'data-key': one.id,
                            href: `${base}/jobs/${one.id}`,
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
                        [job.held ?? words[state], spent(job), job.peakMemory ? `${size(job.peakMemory)} at most` : null]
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
