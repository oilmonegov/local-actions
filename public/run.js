import { h } from './dom.js';
import { band } from './band.js';
import { graph, triggerOf } from './graph.js';
import { icon, stateOf } from './icons.js';
import { source } from './runs.js';
import { brokenTests, detail, explain, lastWord, list, problemText, sayJob, sayStep, verdict } from './say.js';
import { plainOf, readBlocks } from './blocks.js';
import { readLine } from './log.js';
import { drawBlock } from './parts.js';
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
    const plain = (lines ?? [])
        .map(({ text }) => readLine(text))
        .filter(({ kind }) => !['group', 'endgroup', 'debug'].includes(kind))
        .map(({ text }) => plainOf(text));
    const { blocks } = readBlocks(lines ?? []);
    // What was expected says more than any sentence.
    const compared = cause ? null : blocks.findLast(({ kind }) => kind === 'comparison');
    const rest = blocks.filter((block) => block !== compared);
    const command = step.command?.trim();
    const commandLines = command?.split('\n').filter((line) => line.trim()) ?? [];

    return h(
        'section',
        { class: 'evidence', 'data-key': 'evidence' },
        h(
            'div',
            { class: 'why' },
            h('h2', {}, 'What went wrong'),
            h('p', { class: 'cause' }, cause?.what ?? said ?? brokenTests(blocks) ?? lastWord(plain) ?? `“${step.name}” ended with an error.`),
            cause ? h('p', {}, cause.todo) : null,
            compared ? drawBlock(compared) : null,
            command && !cause
                ? h(
                      'div',
                      { class: 'try' },
                      h('p', {}, 'Try it yourself'),
                      h(
                          'div',
                          { class: 'prompt' },
                          h('code', { title: command }, commandLines.at(-1)),
                          h('button', { class: 'button small', type: 'button', onclick: () => onCopy(command, 'Copied the command.') }, commandLines.length > 1 ? `Copy all ${commandLines.length} lines` : 'Copy'),
                      ),
                  )
                : null,
            h(
                'div',
                { class: 'then' },
                h('button', { class: 'button primary', type: 'button', onclick: () => onCopy(problemText(run, job, step, plain), 'Copied. Paste it to a colleague or an assistant.') }, 'Copy the problem'),
                h('a', { class: 'button', href: `${base}/jobs/${encodeURIComponent(job.id)}` }, 'Whole log'),
            ),
        ),
        h(
            'div',
            { class: 'end-of-log', tabindex: '0', role: 'region', 'aria-label': 'The end of its log' },
            h('p', { class: 'hint' }, `The end of “${step.name}”`),
            h('div', { class: 'blocks' }, lines ? rest.map((block, index) => h('div', { 'data-key': index }, drawBlock(block, { onCopy }))) : h('p', { class: 'none' }, 'Reading the log')),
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

/** The steps side by side, each as wide as the time it took: it shows at a glance where the time went. */
function strip(job, onStep) {
    const shown = job.steps.filter(({ startedAt, conclusion }) => startedAt && conclusion !== 'skipped');
    const long = ({ startedAt, completedAt }) => Math.max(0, (completedAt ?? Date.now()) - startedAt);
    const whole = Math.max(1, shown.reduce((sum, step) => sum + long(step), 0));

    return h(
        'div',
        { class: 'strip', role: 'group', 'aria-label': 'Go to a step', 'data-key': 'strip' },
        shown.map((step) =>
            h(
                'button',
                {
                    type: 'button',
                    class: `is-${stateOf(step)}`,
                    'data-key': step.key,
                    style: `flex-grow:${Math.max(2, (long(step) / whole) * 100).toFixed(1)}`,
                    title: `${step.name}: ${spent(step)}`,
                    'aria-label': `${step.name}, ${spent(step)}`,
                    onclick: () => onStep(step.key),
                },
                h('span', {}, sayStep(step)),
            ),
        ),
    );
}

const looks = { read: 'Easy to read', raw: 'As written' };

function step(run, one, onToggle) {
    const words = sayStep(one);

    return h(
        'details',
        { class: `step is-${stateOf(one)}`, 'data-key': one.key, 'data-step': one.key, ontoggle: onToggle },
        h(
            'summary',
            {},
            icon(stateOf(one), 18),
            h('span', { class: 'text' }, h('strong', {}, words), words.replace(/^Running /, 'Run ') === one.name ? null : h('small', {}, one.name)),
            h('span', { class: 'time' }, spent(one)),
        ),
        h('div', { class: 'log', 'data-own': true, role: 'log', 'aria-label': `Log of ${one.name}`, 'aria-live': 'off' }),
    );
}

export function jobPage({ run, job, machine, look, actions }) {
    const base = `#/runs/${run.number}`;
    const state = stateOf(job);

    return h(
        'div',
        { class: 'run fill', 'data-key': `run-${run.number}` },
        head(run, machine, actions, true),
        h(
            'div',
            { class: 'split', 'data-key': 'split' },
            h(
                'nav',
                { class: 'side', 'aria-label': 'This run' },
                h('a', { href: base, class: 'back' }, '← All jobs'),
                run.jobs.map((one) =>
                    h(
                        'a',
                        {
                            'data-key': one.id,
                            href: `${base}/jobs/${encodeURIComponent(one.id)}`,
                            'aria-current': one.id === job.id ? 'page' : null,
                        },
                        icon(stateOf(one), 18),
                        h('span', { class: 'text' }, one.name),
                        h('span', { class: 'time' }, spent(one)),
                    ),
                ),
            ),
            h(
                'section',
                { class: `console is-${state}`, 'data-key': `job-${job.id}` },
                h(
                    'header',
                    {},
                    h(
                        'div',
                        { class: 'text' },
                        h('h2', {}, job.name),
                        h('p', {}, [sayJob(job), spent(job), job.peakMemory ? `${size(job.peakMemory)} of memory at most` : null].filter(Boolean).join(' · ')),
                    ),
                    h('input', { type: 'search', class: 'field', placeholder: 'Find in this log', 'aria-label': 'Find in the open steps', oninput: actions.onFind }),
                    h(
                        'div',
                        { class: 'choice', role: 'group', 'aria-label': 'Show the log' },
                        Object.entries(looks).map(([name, words]) =>
                            h('button', { type: 'button', 'data-key': name, 'aria-pressed': String((name === 'raw') === look.raw), onclick: () => actions.onRaw(name === 'raw') }, words),
                        ),
                    ),
                    h('button', { class: 'button', type: 'button', onclick: actions.onCopyLog }, 'Copy log'),
                ),
                strip(job, actions.onStep),
                h('div', { class: 'pane', 'data-key': 'pane', tabindex: '0', role: 'region', 'aria-label': `Steps of ${job.name}`, onscroll: actions.onPane }, job.steps.map((one) => step(run, one, actions.onToggle))),
                h('button', { class: 'button primary newest', type: 'button', 'data-key': 'newest', onclick: actions.onNewest }, '↓ Newest'),
            ),
        ),
    );
}
