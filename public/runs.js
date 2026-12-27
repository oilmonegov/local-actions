import { h } from './dom.js';
import { band } from './band.js';
import { triggerOf } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { detail, list, plural, sayComputer, verdict } from './say.js';
import { ago, size, spent } from './time.js';
import { print, tracks } from './tracks.js';

/* The first page: what runs now, what waits, how the computer is doing, and what ran before. */

const link = (run) => `#/runs/${run.number}`;

/** Where a run comes from, for a reader: a pull request goes before a branch. */
export const source = (run) => (run.pull ? `in pull request ${run.pull}` : `on ${run.branch}`);

const meta = (run) => [run.workflow, run.pull ? `pull request ${run.pull}` : triggerOf(run).toLowerCase(), run.partial ? 'some jobs' : null].filter(Boolean).join(' · ');

const heading = (run) => h('h2', {}, h('a', { href: link(run) }, verdict(run)));
const about = (run) => [h('strong', {}, run.title), ` ${source(run)}`];

function live(run, lastLine, { onCancel }) {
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
        tracks(run, { base: link(run), limit: 8 }),
        h('code', { class: 'tail', 'data-key': 'tail', 'aria-hidden': 'true' }, lastLine ?? 'Getting ready'),
    );
}

/** Nothing runs: the end of the last run stays on the screen. */
function idle(last, { onRerun }) {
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
        tracks(last, { base: link(last), limit: 8 }),
    );
}

function queue(runs, machine, { onFirst, onCancel, onPause }) {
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
                              h('small', {}, `${run.workflow} · ${run.branch}`),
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

const heats = ['Cool', 'Warm', 'Hot', 'Very hot', 'Too hot'];

/** The last minutes as a line. */
function curve(values) {
    const all = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
    const points = all.map((value, index) => `${((index / (all.length - 1)) * 100).toFixed(1)} ${(27 - Math.min(1, Math.max(0, value)) * 25).toFixed(1)}`);

    return h(
        'svg',
        { class: 'curve', viewBox: '0 0 100 28', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        h('path', { class: 'under', d: `M0 28L${points.join('L')}L100 28Z` }),
        h('path', { class: 'over', d: `M${points.join('L')}` }),
    );
}

const gauge = (name, value, note, level, picture) =>
    h('div', { class: `gauge is-${level}`, 'data-key': name }, h('dt', {}, name), h('dd', {}, value, note ? h('small', {}, note) : null), picture);

/** How the computer is doing, and how much of it may be used. */
function computer(machine, samples, { onBudget }) {
    if (!machine) {
        return null;
    }

    const { docker, host, budget, cpus } = machine;
    const used = 1 - docker.memoryFree / docker.memoryTotal;
    const level = (part) => (part > 0.9 ? 'bad' : part > 0.75 ? 'warn' : 'good');
    const steps = [1, 2, 3, 4, 'auto'];
    const of = (read) => curve(samples.map(read));

    return h(
        'section',
        { class: 'computer', 'aria-label': 'This computer', 'data-key': 'computer' },
        h(
            'details',
            { 'data-key': 'numbers' },
            h('summary', {}, h('strong', {}, sayComputer(machine)), h('span', { class: 'open-word' }, 'Numbers')),
        h(
            'dl',
            {},
            gauge(
                'Heat',
                host ? heats[host.heat] : 'Not known',
                host?.onBattery ? 'on battery' : null,
                host?.heat >= 2 ? 'bad' : host?.heat ? 'warn' : 'good',
                h('span', { class: 'steps', 'aria-hidden': 'true' }, heats.map((_, index) => h('i', { class: host && index <= host.heat ? 'on' : null }))),
            ),
            host &&
                gauge(
                    'Memory',
                    `${Math.round(host.memoryFree * 100)}%`,
                    host.pressure >= 4 ? 'almost full' : host.pressure >= 2 ? 'short' : 'free',
                    host.pressure >= 4 ? 'bad' : host.pressure >= 2 ? 'warn' : level(1 - host.memoryFree),
                    of((one) => (one.host ? 1 - one.host.memoryFree : 0)),
                ),
            gauge('Docker memory', size(docker.memoryFree), 'free', level(used), of((one) => 1 - one.docker.memoryFree / one.docker.memoryTotal)),
            gauge(
                'Processors',
                docker.busy === null ? cpus : `${Math.round(docker.busy * 100)}%`,
                docker.busy === null ? 'in all' : `of ${cpus}`,
                level(docker.busy ?? 0),
                of((one) => one.docker.busy ?? 0),
            ),
        ),
        ),
        h(
            'fieldset',
            { class: 'budget' },
            h('legend', {}, 'Jobs at once, at most'),
            h(
                'div',
                { class: 'choice' },
                [...steps, ...(steps.includes(budget.jobs) ? [] : [budget.jobs])].map((jobs) =>
                    h(
                        'button',
                        {
                            type: 'button',
                            'data-key': jobs,
                            'aria-pressed': String(budget.jobs === jobs),
                            onclick: () => onBudget(jobs),
                        },
                        jobs === 'auto' ? 'Auto' : jobs,
                    ),
                ),
            ),
        ),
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
        h('span', { class: 'branch mono' }, run.branch),
        print(run),
        h('span', { class: 'told' }, reportMark(run)),
        h('span', { class: 'time' }, spent(run) || '–'),
        h('small', { class: 'when' }, ago(run.createdAt)),
    );
}

const filters = { all: 'All', failure: 'Failed', success: 'Passed' };

export function runsPage({ runs, machine, samples, lastLines, filter, search, actions }) {
    const active = runs.filter(({ status }) => status === 'in_progress');
    const waiting = runs
        .filter(({ status }) => status === 'queued')
        .sort((one, other) => one.place - other.place || one.number - other.number);
    const past = runs.filter(({ status }) => status === 'completed');
    const wanted = search.toLowerCase();
    const shown = past.filter(
        (run) =>
            (filter === 'all' || run.conclusion === filter) &&
            `${run.title} ${run.branch} ${run.workflow} ${run.headSha}`.toLowerCase().includes(wanted),
    );

    return h(
        'div',
        { 'data-key': 'runs' },
        h('h1', { class: 'unseen' }, 'Runs'),
        active.length ? active.map((run) => live(run, lastLines.get(run.number), actions)) : idle(past[0], actions),
        computer(machine, samples, actions),
        h(
            'div',
            { class: 'page board', 'data-key': 'board' },
        h(
            'section',
            { class: 'history' },
            h(
                'header',
                {},
                h('h2', {}, 'Earlier'),
                h(
                    'div',
                    { class: 'choice', role: 'group', 'aria-label': 'Show' },
                    Object.entries(filters).map(([name, word]) =>
                        h(
                            'button',
                            {
                                type: 'button',
                                'data-key': name,
                                'aria-pressed': String(filter === name),
                                onclick: () => actions.onFilter(name),
                            },
                            word,
                        ),
                    ),
                ),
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
            queue(waiting, machine, actions),
        ),
    );
}
