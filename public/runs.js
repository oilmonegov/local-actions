import { h } from './dom.js';
import { progressOf, triggerOf } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { ago, size, spent } from './time.js';

/* The first page: what runs now, what waits, how the computer is doing, and what ran before. */

const link = (run) => `#/runs/${run.number}`;
const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

export function meta(run) {
    return [
        `${run.workflow} #${run.number}`,
        run.pull ? `Pull request ${run.pull}` : triggerOf(run),
        run.partial ? 'some jobs' : null,
    ]
        .filter(Boolean)
        .join(' · ');
}

/** One bar, a part for each job, as wide as the job usually takes. */
export function segments(run) {
    const usual = Object.values(run.typical ?? {});
    const middle = usual.length ? usual.reduce((sum, one) => sum + one, 0) / usual.length : 1;

    return h(
        'span',
        {
            class: 'segments',
            role: 'img',
            'aria-label': run.jobs.map((job) => `${job.name}: ${words[stateOf(job)]}`).join(', '),
        },
        run.jobs.map((job) => {
            const took =
                job.conclusion && job.conclusion !== 'skipped' ? job.completedAt - job.startedAt : null;
            const weight = run.typical?.[job.id] ?? (usual.length ? middle : (took ?? 1));

            return h('i', {
                class: `is-${stateOf(job)}`,
                'data-key': job.id,
                title: `${job.name}: ${words[stateOf(job)]}`,
                style: `--done:${progressOf(job, run.typical).toFixed(1)}%;flex-grow:${Math.max(0.25, usual.length ? weight / middle : 1).toFixed(2)}`,
            });
        }),
    );
}

function live(run, lastLine, { onCancel }) {
    const done = run.jobs.filter(({ status }) => status === 'completed').length;
    const left = remaining(run);

    return h(
        'article',
        { class: 'live', 'data-key': `live-${run.number}` },
        h(
            'header',
            {},
            icon(stateOf(run), 34),
            h(
                'div',
                { class: 'text' },
                h('h2', {}, h('a', { href: link(run) }, run.title)),
                h('p', {}, meta(run), ' · ', h('span', { class: 'mono' }, run.branch)),
            ),
            h(
                'p',
                { class: 'clock' },
                h('strong', {}, spent(run)),
                h('span', {}, left ?? `${done} of ${plural(run.jobs.length, 'job')} done`),
            ),
        ),
        segments(run),
        h(
            'ul',
            { class: 'lane' },
            run.jobs.map((job) => {
                const now = job.steps?.find(({ status }) => status === 'in_progress');

                return h(
                    'li',
                    { 'data-key': job.id, class: `is-${stateOf(job)}` },
                    icon(stateOf(job), 16),
                    h('a', { href: `${link(run)}/jobs/${job.id}` }, job.name),
                    h('small', {}, job.held ?? now?.name ?? words[stateOf(job)]),
                    h('span', { class: 'time' }, spent(job)),
                );
            }),
        ),
        h(
            'footer',
            {},
            h('code', { class: 'tail', 'aria-hidden': 'true' }, lastLine ?? 'Getting ready'),
            h('button', { class: 'button small', type: 'button', onclick: () => onCancel(run) }, 'Cancel'),
        ),
    );
}

/** Only said when every job has run here before. */
function remaining(run) {
    if (!run.typical || !run.jobs.every(({ id, status }) => status === 'completed' || run.typical[id])) {
        return null;
    }

    const open = run.jobs.filter(({ status }) => status !== 'completed');
    const longest = Math.max(
        0,
        ...open.map((job) => {
            const all = run.typical[job.id];

            return job.startedAt && !job.held ? Math.max(5_000, all - (Date.now() - job.startedAt)) : all;
        }),
    );
    const minutes = Math.ceil(longest / 60_000);

    return open.length ? (minutes <= 1 ? 'about a minute left' : `at least ${minutes} minutes left`) : null;
}

function idle(last) {
    if (!last) {
        return h(
            'article',
            { class: 'live first', 'data-key': 'first' },
            h('h2', {}, 'Nothing has run here yet'),
            h('p', {}, 'Push a branch, or press New run to choose one. It is checked here the way GitHub would.'),
        );
    }

    return h(
        'article',
        { class: `live rest is-${stateOf(last)}`, 'data-key': 'rest' },
        h(
            'header',
            {},
            icon(stateOf(last), 34),
            h(
                'div',
                { class: 'text' },
                h('h2', {}, h('a', { href: link(last) }, last.title)),
                h('p', {}, `Last run ${words[stateOf(last)].toLowerCase()} ${ago(last.completedAt)} · `, meta(last)),
            ),
            h('p', { class: 'clock' }, h('strong', {}, spent(last)), h('span', {}, 'Nothing is running')),
        ),
    );
}

function queue(runs, machine, { onFirst, onCancel, onPause }) {
    const isPaused = machine?.paused;

    return h(
        'section',
        { class: `panel queue${isPaused ? ' is-paused' : ''}` },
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
            : h('p', { class: 'none' }, isPaused ? 'Nothing starts until you press Go on.' : 'Nothing is waiting.'),
    );
}

const heats = ['Cool', 'Warm', 'Hot', 'Very hot', 'Too hot'];

function meter(name, value, part, level = 'good') {
    return h(
        'div',
        { class: `meter is-${level}` },
        h('dt', {}, name),
        h('dd', {}, value),
        h('i', { 'aria-hidden': 'true', style: `--part:${Math.round(Math.min(1, Math.max(0, part)) * 100)}%` }),
    );
}

function computer(machine, { onBudget }) {
    if (!machine) {
        return null;
    }

    const { docker, host, budget, cpus } = machine;
    const used = 1 - docker.memoryFree / docker.memoryTotal;
    const level = (part) => (part > 0.9 ? 'bad' : part > 0.75 ? 'warn' : 'good');
    const steps = [1, 2, 3, 4, 'auto'];

    return h(
        'section',
        { class: 'panel computer' },
        h('header', {}, h('h2', {}, 'This computer')),
        h(
            'dl',
            {},
            meter('Heat', host ? heats[host.heat] : 'Not known', host ? (host.heat + 0.4) / 4 : 0, host?.heat >= 2 ? 'bad' : host?.heat ? 'warn' : 'good'),
            host &&
                meter(
                    'Memory',
                    host.pressure >= 4 ? 'Almost full' : host.pressure >= 2 ? 'Short' : `${Math.round(host.memoryFree * 100)}% free`,
                    1 - host.memoryFree,
                    host.pressure >= 4 ? 'bad' : host.pressure >= 2 ? 'warn' : level(1 - host.memoryFree),
                ),
            meter('Docker memory', `${size(docker.memoryFree)} free`, used, level(used)),
            meter('Processors', docker.busy === null ? `${cpus}` : `${Math.round(docker.busy * 100)}% of ${cpus}`, docker.busy ?? 0, level(docker.busy ?? 0)),
        ),
        h(
            'fieldset',
            { class: 'choice' },
            h('legend', {}, 'Jobs at once, at most'),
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
        h('p', { class: 'none' }, 'Fewer go at once when the computer is hot or short of memory.'),
    );
}

const reports = { sent: ['On GitHub', 'good'], failed: ['Not reported', 'bad'] };

export const reportMark = (run) => {
    const [word, level] = reports[run.report?.state] ?? [];

    return word ? h('span', { class: `mark is-${level}`, title: run.report.message ?? null }, word) : null;
};

function row(run) {
    return h(
        'li',
        { 'data-key': run.number },
        icon(stateOf(run), 20),
        h('span', { class: 'text' }, h('a', { href: link(run) }, run.title), h('small', {}, meta(run))),
        h('span', { class: 'branch mono' }, run.branch),
        segments(run),
        h('span', { class: 'told' }, reportMark(run)),
        h('span', { class: 'time' }, spent(run) || '–'),
        h('small', { class: 'when' }, ago(run.createdAt)),
    );
}

const filters = { all: 'All', failure: 'Failed', success: 'Passed' };

export function runsPage({ runs, machine, lastLines, filter, search, actions }) {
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
        { class: 'page board', 'data-key': 'runs' },
        h('h1', { class: 'unseen' }, 'Runs'),
        h(
            'div',
            { class: 'now' },
            active.length
                ? active.map((run) => live(run, lastLines.get(run.number), actions))
                : idle(past[0]),
        ),
        h('aside', { 'aria-label': 'Queue and computer' }, queue(waiting, machine, actions), computer(machine, actions)),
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
                : h('p', { class: 'none' }, past.length ? 'No run is like that.' : 'Runs that have ended are listed here.'),
        ),
    );
}
