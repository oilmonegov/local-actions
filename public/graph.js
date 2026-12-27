import { h } from './dom.js';
import { stateOf, words } from './icons.js';
import { sayJob } from './say.js';
import { spent } from './time.js';

/*
 * The jobs of a run as a route map: every job is a stop, and a line runs from each job to those that need it.
 * On a phone the map stands upright, with the names beside the stops.
 */

/** From so many legs on, a matrix is one stop. */
const MANY = 7;
/** Narrower than this, the map stands upright. */
const NARROW = 640;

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

/** What a job really waits for. When it needs A and B, and B needs A, the line from A goes by way of B. */
export function stopsBefore(job, jobs) {
    const reaches = (from, wanted, seen = new Set()) =>
        neededBy(from, jobs).some((one) => {
            if (one === wanted) {
                return true;
            }

            if (seen.has(one.id)) {
                return false;
            }

            seen.add(one.id);

            return reaches(one, wanted, seen);
        });
    const needed = neededBy(job, jobs);

    return needed.filter((one) => !needed.some((other) => other !== one && reaches(other, one)));
}

const START = 'start';

/** Where each stop and each line goes. It only counts, and draws nothing. */
export function routesOf(jobs, width) {
    const columns = columnsOf(jobs);
    const isUpright = width < NARROW;
    const most = Math.max(1, ...columns.map(({ length }) => length));
    const places = new Map();
    let size;
    let bend;

    if (isUpright) {
        const lane = Math.min(30, 130 / Math.max(1, most - 1));
        const [ROW, GAP] = [54, 26];
        let y = 26;
        places.set(START, { x: 20, y, column: -1 });
        y += ROW + GAP;
        columns.forEach((column, index) => {
            column.forEach((job, row) => {
                places.set(job.id, { x: 20 + row * lane, y, column: index });
                y += ROW;
            });
            y += GAP;
        });
        size = { width, height: y - GAP - 20, label: 20 + (most - 1) * lane + 34 };
        bend = GAP + ROW - 36;
    } else {
        const row = most > 8 ? 58 : most > 4 ? 84 : 108;
        const EDGE = 92;
        const pitch = Math.max(178, Math.min(720, (width - 2 * EDGE) / columns.length));
        const height = Math.max(most, 1.6) * row;
        const middle = height / 2 + 6;
        places.set(START, { x: EDGE, y: middle, column: -1 });
        columns.forEach((column, index) =>
            column.forEach((job, place) =>
                places.set(job.id, {
                    x: EDGE + (index + 1) * pitch,
                    y: middle + (place - (column.length - 1) / 2) * row,
                    column: index,
                }),
            ),
        );
        size = { width: 2 * EDGE + columns.length * pitch, height: height + 12, label: Math.min(2 * EDGE + 30, pitch - 34) };
        // All slants are alike, so that lines to the same stop become one.
        bend = { pitch, quarter: row / 4 };
    }

    const lines = jobs.flatMap((job) => {
        const before = stopsBefore(job, jobs).map(({ id }) => id);

        return (before.length ? before : [START]).map((from) => {
            const [one, other] = [places.get(from), places.get(job.id)];
            // A line that passes other stops keeps to the side where none is in its way.
            const isBlocked = [...places.values()].some(
                ({ x, y, column }) =>
                    column > one.column && column < other.column && Math.abs(isUpright ? x - one.x : y - one.y) < 8,
            );

            return { from, to: job.id, d: (isUpright ? upright : level)(one, other, bend, isBlocked, places) };
        });
    });

    return { isUpright, isTight: !isUpright && most > 8, size, places, lines };
}

/** Straight on, a slant half way between two columns, and straight on again, as on the map of an underground. */
function level(from, to, { pitch, quarter }, isEarly) {
    if (Math.abs(from.y - to.y) < 1) {
        return `M${from.x} ${from.y}H${to.x}`;
    }

    const middle = isEarly ? from.x + pitch / 2 : to.x - pitch / 2;
    const down = Math.sign(to.y - from.y);
    const slant = Math.min(quarter, pitch / 5);

    return `M${from.x} ${from.y}H${middle - slant}L${middle} ${from.y + down * slant}V${to.y - down * slant}L${middle + slant} ${to.y}H${to.x}`;
}

function upright(from, to, bend, isEarly, places) {
    if (Math.abs(from.x - to.x) < 1) {
        return `M${from.x} ${from.y}V${to.y}`;
    }

    const all = [...places.values()];
    const end = isEarly
        ? Math.min(...all.filter(({ column }) => column === from.column + 1).map(({ y }) => y)) - 18
        : Math.min(...all.filter(({ column }) => column === to.column).map(({ y }) => y)) - 18;
    const start = end - bend;

    return `M${from.x} ${from.y}V${start}C${from.x} ${start + bend / 2} ${to.x} ${end - bend / 2} ${to.x} ${end}V${to.y}`;
}

const signs = {
    success: 'm10.5 16.5 4 4 7.5-9',
    failure: 'm11.5 11.5 9 9m0-9-9 9',
    held: 'M13 11.5v9M19 11.5v9',
    cancelled: 'M12.5 12.5h7v7h-7z',
    skipped: 'M11 16h10',
};

const spot = (state) =>
    h(
        'span',
        { class: 'platform', 'data-key': `platform-${state}`, role: 'img', 'aria-label': words[state] },
        signs[state] ? h('svg', { viewBox: '0 0 32 32', 'aria-hidden': 'true' }, h('path', { d: signs[state], pathLength: 1 })) : h('i', {}),
    );

/** Drawn first to last: what needs the eye lies on top. */
const layers = ['idle', 'skipped', 'cancelled', 'held', 'success', 'in_progress', 'failure'];

export function graph(run, { base, width = 1100 } = {}) {
    const jobs = folded(run.jobs);
    const { isUpright, isTight, size, places, lines } = routesOf(jobs, width);
    const states = new Map(jobs.map((job) => [job.id, job.status === 'queued' && !job.held ? 'idle' : stateOf(job)]));
    const drawn = lines
        .map((line) => ({ ...line, state: states.get(line.to) }))
        .sort((one, other) => layers.indexOf(one.state) - layers.indexOf(other.state));
    const at = (id) => {
        const { x, y } = places.get(id);

        return `left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;--x:${x.toFixed(1)}px`;
    };

    return h(
        'section',
        { class: `map${isUpright ? ' upright' : ''}${isTight ? ' tight' : ''}`, 'aria-label': 'The jobs of this run, and what each waits for', tabindex: '0' },
        h(
            'div',
            { class: 'canvas', style: `width:${size.width.toFixed(0)}px;height:${size.height.toFixed(0)}px;--label:${size.label.toFixed(0)}px` },
            h(
                'svg',
                { class: 'lines', width: size.width.toFixed(0), height: size.height.toFixed(0), 'aria-hidden': 'true' },
                drawn.map(({ from, to, d, state }) => h('path', { 'data-key': `${from}-${to}`, class: `line-of is-${state}`, d })),
                // One train for each job: lines that share a stretch would show two there.
                drawn.filter(({ state, to }, index) => state === 'in_progress' && drawn.findIndex((one) => one.to === to) === index).map(({ from, to, d }) => h('path', { 'data-key': `train-${from}-${to}`, class: 'train', d })),
            ),
            h(
                'div',
                { class: 'halt begin', 'data-key': START, style: at(START) },
                h('span', { class: 'platform' }),
                h('span', { class: 'name' }, h('strong', {}, triggerOf(run))),
                h('small', {}, run.base ? `into ${run.base}` : run.branch),
            ),
            jobs.map((job) => {
                const state = stateOf(job);
                const said = sayJob(job);
                const done = job.legs?.filter(({ status }) => status === 'completed').length;

                return h(
                    base ? 'a' : 'div',
                    {
                        class: `halt is-${state}`,
                        'data-key': job.id,
                        href: base ? `${base}/jobs/${encodeURIComponent(job.first ?? job.id)}` : null,
                        style: `${at(job.id)};--done:${(job.legs ? (done / job.legs.length) * 100 : progressOf(job, run.typical)).toFixed(1)}%`,
                        title: `${job.name}: ${said}`,
                    },
                    spot(state),
                    h('span', { class: 'name' }, h('strong', {}, job.name)),
                    job.legs
                        ? h(
                              'span',
                              { class: 'legs', role: 'img', 'aria-label': `${done} of ${job.legs.length} done` },
                              job.legs.map((leg) => h('i', { class: `is-${stateOf(leg)}`, title: `${leg.name}: ${words[stateOf(leg)]}` })),
                          )
                        : h('small', {}, [state === 'queued' ? 'Waits' : state === 'held' ? 'Waits for room' : said, ['success', 'in_progress'].includes(state) ? spent(job) : null].filter(Boolean).join(', ')),
                );
            }),
        ),
    );
}
