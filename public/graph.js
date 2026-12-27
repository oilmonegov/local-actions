import { h } from './dom.js';
import { icon, stateOf, words } from './icons.js';
import { sayJob } from './say.js';
import { spent } from './time.js';

/* The jobs of a run as a graph: a column for each step of the way, and a line for each "needs". */

const GAP = 12;
/** From so many legs on, a matrix is one box. */
const MANY = 7;
const BETWEEN = 56;
const END = 148;

const triggers = {
    pull_request: 'Pull request',
    push: 'Push',
    workflow_run: 'After a run',
    workflow_dispatch: 'By hand',
    schedule: 'Schedule',
};

export const triggerOf = ({ event }) => triggers[event] ?? event.replaceAll('_', ' ');

/** How far a job is, from how long it usually takes. It waits at 95% until the job is really done. */
export function progressOf(job, typical) {
    if (job.status !== 'in_progress' || job.held) {
        return job.status === 'completed' ? 100 : 0;
    }

    const usual = typical?.[job.id];

    if (usual) {
        return Math.min(95, ((Date.now() - job.startedAt) / usual) * 100);
    }

    const steps = job.steps ?? [];
    const done = steps.filter(({ status }) => status === 'completed').length;

    return Math.min(95, (done / Math.max(1, steps.length)) * 100);
}

/** The column of each job: one after the last of what it needs. */
export function columnsOf(jobs) {
    const depths = new Map();
    const depthOf = (job, seen = new Set()) => {
        if (depths.has(job.id)) {
            return depths.get(job.id);
        }

        if (seen.has(job.id)) {
            return 0;
        }

        seen.add(job.id);
        const before = neededBy(job, jobs).map((one) => depthOf(one, seen) + 1);
        const depth = Math.max(0, ...before);
        depths.set(job.id, depth);

        return depth;
    };
    const columns = [];
    jobs.forEach((job) => (columns[depthOf(job)] ??= []).push(job));

    return columns.filter(Boolean);
}

export const neededBy = (job, jobs) =>
    jobs.filter((one) => one !== job && (job.needs ?? []).includes(one.caller ?? one.jobId ?? one.id));

const order = ['failure', 'in_progress', 'held', 'queued', 'cancelled', 'success', 'skipped'];

/** A large matrix as one job, with its legs in it. Its state is the one that asks most for the eye. */
export function folded(jobs) {
    const groups = Map.groupBy(jobs, (job) => (job.caller ? job.id : (job.jobId ?? job.id)));

    return [...groups].flatMap(([id, legs]) => {
        if (legs.length < MANY) {
            return legs;
        }

        const first = legs.toSorted((one, other) => order.indexOf(stateOf(one)) - order.indexOf(stateOf(other)))[0];
        const isOver = legs.every(({ status }) => status === 'completed');
        const starts = legs.map(({ startedAt }) => startedAt).filter(Boolean);

        return [
            {
                ...first,
                id,
                jobId: id,
                name: first.name.split(' (')[0],
                legs,
                first: first.id,
                startedAt: starts.length ? Math.min(...starts) : null,
                completedAt: isOver ? Math.max(...legs.map(({ completedAt }) => completedAt ?? 0)) : null,
            },
        ];
    });
}

function line(from, to, state) {
    const middle = (from.x + to.x) / 2;

    return h('path', {
        class: `wire is-${state}`,
        d: `M${from.x} ${from.y}C${middle} ${from.y} ${middle} ${to.y} ${to.x} ${to.y}`,
    });
}

export function graph(run, { base, width = 1100 } = {}) {
    const jobs = folded(run.jobs);
    const columns = columnsOf(jobs);
    const inner = width - 2 * (END + BETWEEN);
    const wide = Math.max(
        200,
        Math.min(340, (inner - BETWEEN * (columns.length - 1)) / Math.max(1, columns.length)),
    );
    const rows = Math.max(1, ...columns.map(({ length }) => length));
    const isTight = rows > 8;
    const HEIGHT = isTight ? 42 : 68;
    const high = rows * HEIGHT + (rows - 1) * GAP;
    const places = new Map();
    columns.forEach((column, index) => {
        const top = (high - (column.length * HEIGHT + (column.length - 1) * GAP)) / 2;
        column.forEach((job, row) =>
            places.set(job.id, {
                x: END + BETWEEN + index * (wide + BETWEEN),
                y: top + row * (HEIGHT + GAP),
            }),
        );
    });
    const all = 2 * END + (columns.length + 1) * BETWEEN + columns.length * wide;
    const middle = high / 2;
    const state = stateOf(run);
    const isOver = run.status === 'completed';
    const into = (job) => (job.status === 'queued' ? 'idle' : stateOf(job));
    const wires = jobs.flatMap((job) => {
        const { x, y } = places.get(job.id);
        const to = { x, y: y + HEIGHT / 2 };
        const needed = neededBy(job, jobs);
        const start = needed.length
            ? needed.map((one) => {
                  const place = places.get(one.id);

                  return line({ x: place.x + wide, y: place.y + HEIGHT / 2 }, to, into(job));
              })
            : [line({ x: END, y: middle }, to, into(job))];
        const isLast = !jobs.some((one) => neededBy(one, jobs).includes(job));

        return isLast
            ? [
                  ...start,
                  line(
                      { x: x + wide, y: y + HEIGHT / 2 },
                      { x: all - END, y: middle },
                      job.status === 'completed' ? stateOf(job) : 'idle',
                  ),
              ]
            : start;
    });
    const passed = run.jobs.filter(({ conclusion }) => conclusion === 'success').length;
    const done = run.jobs.filter(({ status }) => status === 'completed').length;

    return h(
        'section',
        { class: 'graph', 'aria-label': 'The jobs of this run', tabindex: '0' },
        h(
            'div',
            { class: `canvas${isTight ? ' tight' : ''}`, style: `width:${all}px;height:${high}px;--wide:${wide}px;--high:${HEIGHT}px` },
            h('svg', { class: 'wires', width: all, height: high, 'aria-hidden': 'true' }, wires),
            stage('first', triggerOf(run), run.base ? `into ${run.base}` : run.branch, 0, middle),
            jobs.map((job) => {
                const jobState = stateOf(job);
                const { x, y } = places.get(job.id);
                const now = job.steps?.find(({ status }) => status === 'in_progress');

                return h(
                    base ? 'a' : 'div',
                    {
                        class: `node is-${jobState}`,
                        'data-key': job.id,
                        href: base ? `${base}/jobs/${encodeURIComponent(job.first ?? job.id)}` : null,
                        style: `left:${x}px;top:${y}px`,
                    },
                    icon(jobState, 22),
                    h(
                        'span',
                        { class: 'text' },
                        h('strong', {}, job.name),
                        job.legs
                            ? h(
                                  'span',
                                  { class: 'legs', role: 'img', 'aria-label': `${job.legs.filter(({ status }) => status === 'completed').length} of ${job.legs.length} done` },
                                  job.legs.map((leg) => h('i', { class: `is-${stateOf(leg)}`, title: `${leg.name}: ${words[stateOf(leg)]}` })),
                              )
                            : h('small', { title: job.held ?? now?.name }, sayJob(job)),
                    ),
                    h('span', { class: 'time' }, job.legs ? `${job.legs.filter(({ status }) => status === 'completed').length}/${job.legs.length}` : spent(job)),
                    h('i', {
                        class: 'bar',
                        'aria-hidden': 'true',
                        style: `--done:${(job.legs ? 0 : progressOf(job, run.typical)).toFixed(1)}%`,
                    }),
                );
            }),
            stage(
                `last is-${isOver ? state : 'idle'}`,
                isOver ? words[state] : 'Result',
                isOver ? `${passed} of ${run.jobs.length} passed` : `${done} of ${run.jobs.length} done`,
                all - END,
                middle,
            ),
        ),
    );
}

const stage = (name, title, note, x, middle) =>
    h(
        'div',
        { class: `stage ${name}`, style: `left:${x}px;top:${middle}px` },
        h('strong', {}, title),
        h('small', {}, note),
    );
