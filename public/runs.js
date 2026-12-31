import { choice } from './choice.js';
import { computer } from './computer.js';
import { h } from './dom.js';
import { band, fieldOf } from './band.js';
import { graph, triggerOf } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { detail, inLine, list, ordinal, plural, verdict, whyQueued } from './say.js';
import { ago, spent } from './time.js';
import { EXAMPLE_LASTS, exampleAt } from './states.js';
import { print, tracks } from './tracks.js';

/* The first page: what runs now, what waits, how the computer is doing, and what ran before. */

const link = (run) => `#/runs/${run.number}`;

/** A link to GitHub in a new tab, or only the words where the address is not known. */
export const out = (address, text) => (address ? h('a', { class: 'out', href: address, target: '_blank', rel: 'noreferrer' }, text) : String(text));

const commit = (run) => out(run.commitUrl, run.headSha.slice(0, 7));
const dotted = (parts) => parts.filter(Boolean).flatMap((part, index) => (index ? [' · ', part] : [part]));

// The links come before a branch, so that a long name never cuts them off.
const meta = (run) =>
    dotted([run.workflow, run.pull ? ['pull request ', out(run.pullUrl, run.pull)] : null, commit(run), run.pull ? null : run.branch, run.partial ? 'some jobs' : null]);

const heading = (run) => h('h2', {}, h('a', { href: link(run) }, verdict(run)));
/** Where a run comes from, for a reader: a pull request goes before a branch. */
export const about = (run) => [
    h('strong', {}, run.title),
    run.pull ? [' in pull request ', out(run.pullUrl, run.pull)] : ` on ${run.branch}`,
    ' at ',
    commit(run),
];

/** The way the jobs go, as wide as the page. One job has no way to show. */
const way = (run, width) => (run.jobs.length > 1 ? graph(run, { base: link(run), width }) : null);

/** When each job ran, and the last line of a run that goes on. */
const times = (run, lastLine, isNarrow) =>
    h(
        'div',
        { class: 'times', 'data-field': fieldOf(run), 'data-key': `times-${run.number}` },
        tracks(run, { base: link(run), limit: 8, isNarrow }),
        run.status === 'in_progress' ? h('code', { class: 'tail', 'data-key': 'tail', 'aria-hidden': 'true' }, lastLine ?? 'Getting ready') : null,
    );

function live(run, width, below, { onCancel }) {
    const done = run.jobs.filter(({ status }) => status === 'completed').length;

    return band(
        run,
        {
            title: heading(run),
            about: about(run),
            more: detail(run),
            note: `${done} of ${plural(run.jobs.length, 'job')} done`,
            actions: h('button', { class: 'button', type: 'button', onclick: () => onCancel(run) }, run.cancelling ? 'Stopping' : 'Cancel run'),
        },
        way(run, width),
        below,
    );
}

/** Nothing runs: the end of the last run stays on the screen. */
function idle(last, width, { onRerun }) {
    if (!last) {
        return h(
            'section',
            { class: 'band first', 'data-field': 'none', 'data-key': 'first' },
            h(
                'header',
                {},
                h('h2', {}, 'Push a branch, and it is checked here'),
                h('p', { class: 'about' }, h('span', {}, 'Your workflows run on this computer the way GitHub would run them. Press New run to start with a branch you have.')),
            ),
            h('p', { class: 'more-words' }, 'It will look like this. These jobs are only drawn.'),
            graph(exampleAt(Date.now() - (Date.now() % (EXAMPLE_LASTS + 3_000))), { width }),
        );
    }

    return band(
        last,
        {
            title: heading(last),
            about: about(last),
            more: detail(last),
            note: ago(last.completedAt),
            actions: h('button', { class: 'button', type: 'button', onclick: () => onRerun(last, false) }, 'Run again'),
        },
        way(last, width),
    );
}

function queue(runs, all, machine, { onFirst, onCancel, onPause }) {
    const isPaused = machine?.paused;

    return h(
        'section',
        { class: `queue${isPaused ? ' is-paused' : ''}` },
        h(
            'header',
            {},
            h('h2', {}, isPaused ? 'Queue, on hold' : 'Queue', runs.length ? h('b', {}, runs.length) : null),
            h(
                'button',
                { class: 'button small', type: 'button', 'aria-pressed': String(Boolean(isPaused)), onclick: onPause },
                isPaused ? 'Go on' : 'Hold',
            ),
        ),
        runs.length
            ? h(
                  'ol',
                  {},
                  runs.map((run, index) =>
                      h(
                          'li',
                          { 'data-key': run.number },
                          icon('queued', 16),
                          h(
                              'span',
                              { class: 'text' },
                              h('a', { href: link(run) }, run.title),
                              h('small', {}, dotted([run.workflow, run.pull ? ['pull request ', out(run.pullUrl, run.pull)] : null, commit(run), run.branch])),
                              h('small', { class: 'turn' }, `${ordinal(index + 1)} · ${whyQueued(run, all, machine)}`),
                          ),
                          index > 0 &&
                              h(
                                  'button',
                                  {
                                      class: 'button quiet square small',
                                      type: 'button',
                                      'aria-label': `Put run ${run.number} first`,
                                      title: 'Put first',
                                      onclick: () => onFirst(run),
                                  },
                                  '↑',
                              ),
                          h(
                              'button',
                              {
                                  class: 'button quiet square small',
                                  type: 'button',
                                  'aria-label': `Take run ${run.number} out of the queue`,
                                  title: 'Take out',
                                  onclick: () => onCancel(run),
                              },
                              '×',
                          ),
                      ),
                  ),
              )
            : h('p', { class: 'none' }, isPaused ? 'Nothing starts until you press Go on.' : 'Nothing is waiting. New pushes line up here.'),
    );
}

const reports = { sent: ['On GitHub', 'good'], failed: ['Not reported', 'bad'] };

const reportMark = (run) => {
    const [word, level] = reports[run.report?.state] ?? [];

    return word ? h('span', { class: `mark is-${level}`, title: run.report.message ?? null }, word) : null;
};

function row(run) {
    const broken = run.jobs.filter(({ conclusion }) => conclusion === 'failure').map(({ name }) => name);

    return h(
        'li',
        { 'data-key': run.number },
        icon(stateOf(run), 24),
        h('span', { class: 'text' }, h('a', { href: link(run) }, run.title), h('small', {}, meta(run), broken.length ? h('span', { class: 'mark is-bad' }, ` · ${list(broken)} failed`) : null)),
        print(run),
        h('span', { class: 'told' }, reportMark(run)),
        h('span', { class: 'time' }, spent(run) || '–'),
        h('small', { class: 'when' }, ago(run.createdAt)),
    );
}

const filters = { all: 'All', failure: 'Failed', success: 'Passed' };

export function runsPage({ runs, machine, samples, lastLines, filter, search, width, beside, actions }) {
    const active = runs.filter(({ status }) => status === 'in_progress');
    const waiting = inLine(runs);
    const past = runs.filter(({ status }) => status === 'completed');
    const wanted = search.toLowerCase();
    const shown = past.filter(
        (run) =>
            (filter === 'all' || run.conclusion === filter) &&
            `${run.title} ${run.branch} ${run.workflow} ${run.headSha}`.toLowerCase().includes(wanted),
    );

    // The run nearest to the columns has its times in them. With more runs at once, the ones above keep theirs.
    const nearest = active.at(-1) ?? past[0];
    const running = active.flatMap(({ jobs }) => jobs).filter(({ status, held }) => status === 'in_progress' && !held).length;

    return h(
        'div',
        { 'data-key': 'runs' },
        h('h1', { class: 'unseen' }, 'Runs'),
        active.length ? active.map((run) => live(run, width, run === nearest ? null : times(run, lastLines.get(run.number), width < 640), actions)) : idle(past[0], width, actions),
        h(
            'div',
            { class: 'page board', 'data-key': 'board' },
            nearest ? times(nearest, lastLines.get(nearest.number), width - beside < 640) : null,
            h('div', { class: 'beside', 'data-key': 'beside' }, queue(waiting, runs, machine, actions), computer(machine, samples, running, actions)),
            h(
            'section',
            { class: 'history' },
            h(
                'header',
                {},
                h('h2', {}, 'Earlier'),
                choice({ name: 'Show', options: filters, value: filter, onChange: actions.onFilter }),
                h('input', {
                    type: 'search',
                    class: 'field',
                    placeholder: 'Find by title, branch or commit',
                    'aria-label': 'Find a run',
                    oninput: actions.onSearch,
                }),
            ),
            shown.length
                ? h('ul', { class: 'rows' }, shown.slice(0, 100).map(row))
                : h('p', { class: 'none' }, past.length ? 'No run matches. Try another word, or choose All.' : 'Runs that have ended are listed here.'),
            ),
        ),
    );
}
