import { h } from './dom.js';
import { stateOf, words } from './icons.js';
import { kindOf, pictureOf } from './kinds.js';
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

/** A way of straight pieces, with its corners rounded. */
function rounded(points, most = 20) {
    const way = points.filter(([x, y], index) => !index || Math.hypot(x - points[index - 1][0], y - points[index - 1][1]) > 0.5);
    const text = ([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`;
    const towards = ([x, y], [toX, toY], by) => {
        const long = Math.hypot(toX - x, toY - y);

        return [x + ((toX - x) / long) * by, y + ((toY - y) / long) * by];
    };

    let long = 0;
    const d = way
        .map((point, index) => {
            const [before, after] = [way[index - 1], way[index + 1]];

            if (before) {
                long += Math.hypot(point[0] - before[0], point[1] - before[1]);
            }

            if (!before || !after) {
                return `${before ? 'L' : 'M'}${text(point)}`;
            }

            const by = Math.min(most, Math.hypot(point[0] - before[0], point[1] - before[1]) / 2, Math.hypot(point[0] - after[0], point[1] - after[1]) / 2);

            const [start, end] = [towards(point, before, by), towards(point, after, by)];
            // A round corner is shorter than a sharp one: about a third of the way from the chord to the corner.
            long -= (2 * by - Math.hypot(end[0] - start[0], end[1] - start[1])) / 3;

            return `L${text(start)}Q${text(point)} ${text(end)}`;
        })
        .join('');

    return { d, long };
}

/**
 * Where each stop and each line goes. It only counts, and draws nothing.
 *
 * Jobs that need the same jobs share a junction: all lines come together there and part again, so none has to cross.
 * The map is laid out along its way ("on") and across it ("off"); upright, the two change places.
 */
export function routesOf(jobs, width) {
    const columns = columnsOf(jobs);
    const isUpright = width < NARROW;
    const most = Math.max(1, ...columns.map(({ length }) => length));
    const isTight = !isUpright && most > 8;
    const places = new Map();
    const groups = new Map();

    jobs.forEach((job) => {
        const from = stopsBefore(job, jobs).map(({ id }) => id);
        const key = from.length ? from.toSorted().join('+') : START;
        groups.set(key, { from: from.length ? from : [START], to: [...(groups.get(key)?.to ?? []), job.id] });
    });

    const lane = Math.min(36, 150 / Math.max(1, most - 1));
    const spot = isUpright ? (lane < 20 ? 14 : lane < 30 ? 26 : 38) : isTight ? 28 : 52;
    const clear = spot / 2 + (spot < 20 ? 4 : 7);
    // The words of a stop stand below it.
    const below = isUpright ? clear + 2 : isTight ? clear + 16 : spot / 2 + 50;
    let size;
    let pitch = 0;

    if (isUpright) {
        const ROW = 60;
        let on = 34;
        places.set(START, { on, off: 26, column: -1 });
        columns.forEach((column, index) => {
            const isJoined = [...groups.values()].some(({ from, to }) => from.length > 1 && to.some((id) => column.some((job) => job.id === id)));
            on += ROW + (isJoined ? 84 : 34);
            column.forEach((job, row) => places.set(job.id, { on: on + row * ROW, off: 26 + row * lane, column: index }));
            on += (column.length - 1) * ROW;
        });
        size = { width, height: on + 34, label: 26 + (most - 1) * lane + spot / 2 + 18 };
    } else {
        const ROW = isTight ? 62 : most > 4 ? 112 : 126;
        const EDGE = 92;
        pitch = Math.max(196, Math.min(720, (width - 2 * EDGE) / columns.length));
        const across = Math.max(most, 1.5) * ROW;
        const middle = across / 2 - (isTight ? 0 : 14);
        places.set(START, { on: EDGE, off: middle, column: -1 });
        columns.forEach((column, index) =>
            column.forEach((job, place) =>
                places.set(job.id, { on: EDGE + (index + 1) * pitch, off: middle + (place - (column.length - 1) / 2) * ROW, column: index }),
            ),
        );
        size = { width: 2 * EDGE + columns.length * pitch, height: across + 8, label: Math.min(2 * EDGE + 30, pitch - 34) };
    }

    const stops = [...places.values()];
    const isFree = (off, from, to) => stops.every((one) => one.column <= from || one.column >= to || off < one.off - clear - 2 || off > one.off + below);
    const draw = (points) => rounded(points.map(([on, off]) => (isUpright ? [off, on] : [on, off])), isUpright ? 14 : 20);
    const edgeOf = (column, side) => side * Math.max(...stops.filter((one) => one.column === column).map(({ on }) => side * on));

    /** From one place to another. Past other columns it takes a height on which nobody stands. */
    const way = (from, to, bendAt, isOut) => {
        const start = [from.on + from.clear, from.off];
        const end = [to.on - to.clear, to.off];
        const slant = (one, other, near) => {
            const long = Math.abs(other - one);
            const room = Math.max(12, isUpright ? 30 : pitch * 0.24);

            return near[1] === 'out' ? [near[0], near[0] + Math.min(long, room)] : [near[0] - Math.min(long, room), near[0]];
        };

        if (to.column - from.column <= 1 || isFree(from.off, from.column, to.column)) {
            const [a, b] = slant(from.off, to.off, [bendAt, isOut ? 'out' : 'in']);

            return draw([start, [a, from.off], [b, to.off], end]);
        }

        const heights = stops.map(({ off }) => off).flatMap((off) => [off, off - clear - 10, off + below + 6]);
        const free = heights.filter((off) => off > 8 && isFree(off, from.column, to.column)).sort((one, other) => Math.abs(one - from.off) - Math.abs(other - from.off))[0] ?? from.off;
        const leave = slant(from.off, free, [edgeOf(from.column, 1) + clear + 8, 'out']);
        const back = slant(free, to.off, [bendAt, isOut ? 'out' : 'in']);

        return draw([start, [leave[0], from.off], [leave[1], free], [back[0], free], [back[1], to.off], end]);
    };

    const lines = [];
    const junctions = [];

    for (const [key, { from, to }] of groups) {
        const targets = to.map((id) => ({ id, clear, ...places.get(id) }));
        const sources = from.map((id) => ({ id, clear: id === START ? 17 : clear, ...places.get(id) }));
        const last = Math.max(...sources.map(({ column }) => column));
        const first = Math.min(...targets.map(({ column }) => column));
        const [left, right] = [edgeOf(last, 1), edgeOf(first, -1)];

        if (sources.length === 1) {
            const [source] = sources;
            const bendAt = isUpright ? left + clear + 4 : source.on + pitch * 0.34;
            targets.forEach((target) => lines.push({ from: source.id, to: target.id, isLast: true, shared: targets.length > 1 ? bendAt - source.on - source.clear : 0, ...way(source, target, bendAt, true) }));
            continue;
        }

        const offs = [...sources, ...targets].map(({ off }) => off);
        const joint = { id: `joint-${key}`, column: last + 0.5, clear: 9, on: isUpright ? (left + right) / 2 : left + pitch * 0.5, off: targets.length === 1 ? targets[0].off : (Math.min(...offs) + Math.max(...offs)) / 2 };

        while (junctions.some(({ on, off }) => Math.abs(on - joint.on) < 20 && Math.abs(off - joint.off) < 26)) {
            joint.off += 28;
        }

        junctions.push({ ...joint, from });
        sources.forEach((source) => lines.push({ from: source.id, to: joint.id, isLast: false, shared: 0, ...way(source, joint, joint.on - 13, false) }));
        targets.forEach((target) => lines.push({ from: joint.id, to: target.id, isLast: true, shared: 4, ...way(joint, target, joint.on + 13, true) }));
    }

    if (!isUpright) {
        const lowest = Math.max(...lines.flatMap(({ d }) => [...d.matchAll(/[\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y))));
        size.height = Math.max(size.height, lowest + 14);
    }

    const seen = ({ on, off, ...more }) => ({ ...more, x: isUpright ? off : on, y: isUpright ? on : off });

    return { isUpright, isTight, size, spot, lines, junctions: junctions.map(seen), places: new Map([...places].map(([id, place]) => [id, seen(place)])) };
}

const signs = {
    success: 'm5 8.3 2.2 2.2L11.2 6',
    failure: 'm5.5 5.5 5 5m0-5-5 5',
    held: 'M6.3 5.5v5M9.7 5.5v5',
    cancelled: 'M6 6h4v4H6z',
    skipped: 'M5 8h6',
};

/** A picture of what the job does, a ring that fills up as it gets on, and a sign for how it went. */
const platform = (state, picture) =>
    h(
        'span',
        { class: 'platform', 'data-key': `platform-${state}`, role: 'img', 'aria-label': words[state] ?? null },
        h('svg', { class: 'picture', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, h('path', { d: picture })),
        signs[state] ? h('svg', { class: 'sign', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, h('path', { d: signs[state], pathLength: 1 })) : null,
    );

const began = ['success', 'failure', 'in_progress'];

export function graph(run, { base, width = 1100 } = {}) {
    const jobs = folded(run.jobs);
    const { isUpright, isTight, size, spot, places, lines, junctions } = routesOf(jobs, width);
    const known = new Map(
        jobs.map((job) => {
            const over = job.legs?.filter(({ status }) => status === 'completed').length;

            return [job.id, { state: stateOf(job), done: job.legs ? (over / job.legs.length) * 100 : progressOf(job, run.typical), over }];
        }),
    );
    const isPassed = (id) => id === START || known.get(id)?.state === 'success';
    /** A line to a job looks like that job; a line to a junction like the job it comes from. */
    const stateOfLine = ({ from, to, isLast }) => (isLast ? known.get(to).state : isPassed(from) ? 'success' : known.get(from).state === 'failure' ? 'failure' : 'queued');
    const at = ({ x, y, column }) => `left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;--x:${x.toFixed(1)}px;--column:${column + 1}`;
    const TRAIN = isUpright || isTight ? 15 : 21;
    const drawn = lines.map((line) => {
        const state = stateOfLine(line);
        // A train sets out where its line is its own, and stops in front of the platform.
        const begin = Math.min(line.long * 0.5, line.shared + TRAIN + 12);
        const reached = begin + ((line.long - TRAIN - begin) * (known.get(line.to)?.done ?? 100)) / 100;

        return { ...line, key: `${line.from}>${line.to}`, state, done: state === 'in_progress' ? reached : line.long + 2 };
    });
    const order = (state) => began.indexOf(state);

    return h(
        'section',
        { class: `map${isUpright ? ' upright' : ''}${isTight ? ' tight' : ''}${spot < 20 ? ' dots' : ''}`, 'aria-label': 'The jobs of this run, and what each waits for', tabindex: '0' },
        h(
            'div',
            { class: 'canvas', style: `width:${size.width.toFixed(0)}px;height:${size.height.toFixed(0)}px;--label:${size.label.toFixed(0)}px;--spot:${spot}px` },
            h(
                'svg',
                { class: 'lines', width: size.width.toFixed(0), height: size.height.toFixed(0), 'aria-hidden': 'true' },
                h('g', { 'data-key': 'beds' }, drawn.map(({ key, d, state }) => h('path', { 'data-key': key, class: `bed is-${state}`, d }))),
                h(
                    'g',
                    { 'data-key': 'done' },
                    drawn
                        .filter(({ state }) => began.includes(state))
                        .sort((one, other) => order(one.state) - order(other.state))
                        .map(({ key, d, state, done }) =>
                            h('path', { 'data-key': key, class: `rail is-${state}`, d, style: `--done:${done.toFixed(1)}` }),
                        ),
                ),
                h(
                    'g',
                    { 'data-key': 'light' },
                    drawn
                        .filter(({ state }) => state === 'in_progress')
                        .map(({ key, d, done }) => h('path', { 'data-key': key, class: 'light', d, style: `--done:${done.toFixed(1)}` })),
                ),
            ),
            junctions.map((joint) => h('i', { class: `joint${joint.from.every(isPassed) ? ' is-success' : ''}`, 'data-key': joint.id, style: at(joint) })),
            // The train of a job stands as far along its line as the job is.
            drawn
                .filter(({ isLast, state }) => isLast && state === 'in_progress')
                .map(({ to, d, done }) =>
                    h(
                        'span',
                        { class: 'train is-in_progress', 'data-key': `train-${to}`, 'aria-hidden': 'true', style: `offset-path:path('${d}');offset-distance:${done.toFixed(1)}px` },
                        [1, 2, 3].map(() => h('i')),
                    ),
                ),
            h(
                'div',
                { class: 'halt begin', 'data-key': START, style: at(places.get(START)) },
                platform('begin', pictureOf(run.base || run.event === 'pull_request' ? 'pull' : 'push')),
                h('span', { class: 'words' }, h('strong', {}, triggerOf(run)), h('small', {}, run.base ? `into ${run.base}` : run.branch)),
            ),
            jobs.map((job) => {
                const { state, done, over } = known.get(job.id);
                const said = sayJob(job);

                return h(
                    base ? 'a' : 'div',
                    {
                        class: `halt is-${state}`,
                        'data-key': job.id,
                        href: base ? `${base}/jobs/${encodeURIComponent(job.first ?? job.id)}` : null,
                        style: `${at(places.get(job.id))};--done:${done.toFixed(1)}%`,
                        title: `${job.name}: ${said}`,
                    },
                    platform(state, pictureOf(kindOf(job))),
                    h(
                        'span',
                        { class: 'words' },
                        h('strong', {}, job.name),
                        job.legs
                            ? h(
                                  'span',
                                  { class: 'legs', role: 'img', 'aria-label': `${over} of ${job.legs.length} done` },
                                  job.legs.map((leg) => h('i', { class: `is-${stateOf(leg)}`, title: `${leg.name}: ${words[stateOf(leg)]}` })),
                              )
                            : h('small', {}, [state === 'queued' ? 'Waits' : state === 'held' ? 'Waits for room' : said, ['success', 'in_progress'].includes(state) ? spent(job) : null].filter(Boolean).join(', ')),
                    ),
                );
            }),
        ),
    );
}
