import { h } from './dom.js';
import { icon, stateOf, words } from './icons.js';
import { spent } from './time.js';

/* The jobs of a run as a graph: a column for each step of the way, and a line for each "needs". */

const HEIGHT = 66;
const GAP = 14;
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

const neededBy = (job, jobs) =>
    jobs.filter((one) => one !== job && (job.needs ?? []).includes(one.caller ?? one.jobId ?? one.id));

function line(from, to, state) {
    const middle = (from.x + to.x) / 2;

    return h('path', {
        class: `wire is-${state}`,
        d: `M${from.x} ${from.y}C${middle} ${from.y} ${middle} ${to.y} ${to.x} ${to.y}`,
    });
}

export function graph(run, { base, width = 1100 } = {}) {
    const { jobs } = run;
    const columns = columnsOf(jobs);
    const inner = width - 2 * (END + BETWEEN);
    const wide = Math.max(
        200,
        Math.min(340, (inner - BETWEEN * (columns.length - 1)) / Math.max(1, columns.length)),
    );
    const rows = Math.max(1, ...columns.map(({ length }) => length));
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
    const done = jobs.filter(({ status }) => status === 'completed').length;

    return h(
        'section',
        { class: 'graph', 'aria-label': 'The jobs of this run', tabindex: '0' },
        h(
            'div',
            { class: 'canvas', style: `width:${all}px;height:${high}px;--wide:${wide}px` },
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
                        href: base ? `${base}/jobs/${job.id}` : null,
                        style: `left:${x}px;top:${y}px`,
                    },
                    icon(jobState, 20),
                    h(
                        'span',
                        { class: 'text' },
                        h('strong', {}, job.name),
                        h('small', {}, job.held ?? now?.name ?? words[jobState]),
                    ),
                    h('span', { class: 'time' }, spent(job)),
                    h('i', {
                        class: 'bar',
                        'aria-hidden': 'true',
                        style: `--done:${progressOf(job, run.typical).toFixed(1)}%`,
                    }),
                );
            }),
            stage(
                `last is-${isOver ? state : 'idle'}`,
                isOver ? words[state] : 'Result',
                `${done} of ${jobs.length} done`,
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
