import { h } from './dom.js';
import { neededBy } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { sayJob } from './say.js';
import { duration, spent } from './time.js';

/*
 * The jobs of a run as tracks over time, like a recording: what ran side by side, what waited and for how long, and
 * what is still to come. What is to come is drawn from how long each job took the last times.
 */

/** When each job began and ended, or probably will. Without earlier runs there is nothing to go by. */
export function scheduleOf(run, now = Date.now()) {
    const from = run.startedAt;
    const at = run.completedAt ?? now;
    const ends = new Map();

    const endOf = (job, seen = new Set()) => {
        if (job.status === 'completed') {
            return job.completedAt ?? at;
        }

        if (ends.has(job.id) || seen.has(job.id)) {
            return ends.get(job.id) ?? null;
        }

        seen.add(job.id);
        const usual = run.typical?.[job.id];
        const needed = neededBy(job, run.jobs).map((one) => endOf(one, seen));
        const isGoing = job.startedAt && !job.held;
        const start = isGoing ? job.startedAt : needed.includes(null) ? null : Math.max(at, ...needed);
        const end = usual && start !== null ? Math.max(at, start + usual) : null;
        ends.set(job.id, end);

        return end;
    };

    const jobs = run.jobs.map((job) => {
        const isGoing = job.startedAt && !job.held && job.conclusion !== 'skipped';
        const needed = neededBy(job, run.jobs);
        const isReady = needed.every(({ status }) => status === 'completed');
        const ready = isReady ? Math.max(from, ...needed.map(({ completedAt }) => completedAt ?? from)) : null;
        const end = endOf(job);
        const usual = run.typical?.[job.id];

        return {
            job,
            ready,
            start: isGoing ? job.startedAt : null,
            end: isGoing ? (job.completedAt ?? at) : null,
            // Where it will probably stand: the rest of a job that goes, or the whole of one that waits.
            ghost: job.status !== 'completed' && end !== null ? [isGoing ? at : end - usual, end] : null,
        };
    });
    const last = Math.max(at, ...jobs.map(({ ghost }) => ghost?.[1] ?? 0));
    const isOver = run.status === 'completed';
    const isKnown = jobs.every(({ job, ghost }) => job.status === 'completed' || ghost);

    return { from, now: at, to: isOver ? last : from + Math.max(5_000, (last - from) * (isKnown ? 1.02 : 1.3)), jobs };
}

const asTime = (time) => duration(1, 1 + time).replace(/ 0[sm]$/, '');
const sayBar = ({ said }) => said;

/** @param limit How many jobs at most. Those that go, wait or failed are kept first. */
export function tracks(run, { base, limit = Infinity, isNarrow = false } = {}) {
    if (!run.startedAt || !run.jobs.length) {
        return null;
    }

    const { from, to, now, jobs } = scheduleOf(run);
    const whole = Math.max(1, to - from);
    const part = (time) => Math.max(0, Math.min(1, (time - from) / whole)) * 100;
    const place = (start, end) => `left:${part(start).toFixed(2)}%;width:${Math.max(0.4, part(end) - part(start)).toFixed(2)}%`;
    // Too many to show: first what goes or waits, then what failed.
    const rank = ({ job }) => (job.status !== 'completed' ? 0 : job.conclusion === 'failure' ? 1 : 2);
    const chosen = new Set(jobs.toSorted((one, other) => rank(one) - rank(other)).slice(0, limit));
    const kept = jobs.filter((one) => chosen.has(one));

    return h(
        'div',
        { class: 'tracks', 'data-key': 'tracks' },
        h(
            'ui-waterfall',
            {
                'aria-label': 'The jobs over time',
                style: `--rows:${kept.length}`,
                '.format': asTime,
                '.getBarLabel': sayBar,
                '.range': [0, whole],
                '.items': kept.map(({ job, start, end, ghost }) => {
                    const begin = (start ?? ghost?.[0] ?? now) - from;

                    return {
                        value: job.id,
                        label: job.name,
                        start: Math.max(0, begin),
                        duration: Math.max(0, (ghost?.[1] ?? end ?? now) - from - begin),
                        said: [sayJob(job), spent(job)].filter(Boolean).join(', '),
                    };
                }),
                '.value': null,
                onvaluechange({ detail }) {
                    // A click with a key held down opens the link elsewhere, and this page stays.
                    if (base && detail.value && !detail.event?.metaKey && !detail.event?.ctrlKey && !detail.event?.shiftKey) {
                        location.hash = `${base}/jobs/${encodeURIComponent(detail.value)}`;
                    }
                },
            },
            h(
                'ui-waterfall-header-row',
                {},
                h('ui-waterfall-column-header', {}, 'Job'),
                h('ui-waterfall-column-header', {}, 'Took'),
                h(
                    'ui-waterfall-column-header',
                    { 'aria-label': 'Time since the start' },
                    h('ui-waterfall-axis', { 'data-own': true, 'max-ticks': isNarrow ? 3 : 6 }),
                    run.status === 'completed' ? null : h('ui-waterfall-mark', { 'data-key': 'now', time: Math.round(now - from) }, 'Now'),
                ),
            ),
            kept.map(({ job, ready, start, end, ghost }) => {
                const state = stateOf(job);
                const cuts = (job.steps ?? [])
                    .filter(({ completedAt }) => start && completedAt && completedAt < end)
                    .map(({ completedAt }) => ((completedAt - start) / (end - start)) * 100)
                    .filter((cut, index, all) => cut > 2 && cut < 98 && cut - (all[index - 1] ?? 0) > 2);
                const waitsTo = start ?? (job.held ? now : null);

                return h(
                    'ui-waterfall-row',
                    { 'data-key': job.id, value: job.id, class: `is-${state}` },
                    h(
                        'ui-waterfall-row-header',
                        {},
                        icon(state, 18),
                        h(
                            'span',
                            { class: 'text' },
                            base ? h('a', { href: `${base}/jobs/${encodeURIComponent(job.id)}`, tabindex: '-1' }, job.name) : h('strong', {}, job.name),
                            h('small', { title: sayJob(job) }, sayJob(job)),
                        ),
                    ),
                    h('ui-waterfall-cell', { class: 'time' }, spent(job) || (state === 'skipped' ? 'not run' : 'waits')),
                    h(
                        'ui-waterfall-bar',
                        {},
                        ready && waitsTo && waitsTo - ready > whole / 150
                            ? h('i', { class: 'waited', 'data-key': 'waited', style: place(ready, waitsTo) })
                            : null,
                        ghost ? h('i', { class: 'ghost', 'data-key': 'ghost', style: place(...ghost) }) : null,
                        start
                            ? h(
                                  'i',
                                  { class: 'clip', 'data-key': 'clip', style: place(start, end) },
                                  cuts.map((cut) => h('b', { style: `left:${cut.toFixed(1)}%` })),
                              )
                            : null,
                    ),
                );
            }),
        ),
        kept.length < jobs.length ? h('p', { class: 'more' }, h('a', { href: base }, `And ${jobs.length - kept.length} more jobs`)) : null,
    );
}

/** The same picture as small as it goes: what a run looked like, to know it by in a list. */
export function print(run) {
    const from = run.startedAt;
    const whole = Math.max(1, (run.completedAt ?? Date.now()) - from);
    const jobs = run.jobs.filter(({ startedAt, conclusion }) => startedAt && conclusion !== 'skipped').slice(0, 9);

    return h(
        'span',
        {
            class: 'print',
            role: 'img',
            'aria-label': run.jobs.map((job) => `${job.name}: ${words[stateOf(job)]}`).join(', '),
        },
        jobs.map((job) => {
            const start = Math.max(0, Math.min(0.96, (job.startedAt - from) / whole));
            const wide = Math.max(0.04, Math.min(1 - start, ((job.completedAt ?? Date.now()) - job.startedAt) / whole));

            return h('i', {
                class: `is-${stateOf(job)}`,
                title: `${job.name}: ${words[stateOf(job)]}`,
                style: `margin-left:${(start * 100).toFixed(1)}%;width:${(wide * 100).toFixed(1)}%`,
            });
        }),
    );
}
