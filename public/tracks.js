import { h } from './dom.js';
import { neededBy } from './graph.js';
import { icon, stateOf, words } from './icons.js';
import { sayJob } from './say.js';
import { duration, spent } from './time.js';

/*
 * The jobs of a run as tracks over time, like a recording: what ran side by side, what waited and for how long, and
 * what is still to come. What is to come is drawn from how long each job took the last times.
 */

const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400].map((seconds) => seconds * 1000);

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

/** @param limit How many jobs at most. Those that go, wait or failed are kept first. */
export function tracks(run, { base, limit = Infinity, isPlain = false } = {}) {
    if (!run.startedAt || !run.jobs.length) {
        return null;
    }

    const { from, to, now, jobs } = scheduleOf(run);
    const whole = Math.max(1, to - from);
    const part = (time) => Math.max(0, Math.min(1, (time - from) / whole)) * 100;
    const place = (start, end) => `left:${part(start).toFixed(2)}%;width:${Math.max(0.4, part(end) - part(start)).toFixed(2)}%`;
    const every = TICKS.find((tick) => whole / tick <= 7) ?? whole / 6;
    const marks = Array.from({ length: Math.floor(whole / every) + 1 }, (_, index) => index * every).filter(
        (mark) => mark / whole < 0.97,
    );
    // Too many to show: first what goes or waits, then what failed.
    const rank = ({ job }) => (job.status !== 'completed' ? 0 : job.conclusion === 'failure' ? 1 : 2);
    const chosen = new Set(jobs.toSorted((one, other) => rank(one) - rank(other)).slice(0, limit));
    const kept = jobs.filter((one) => chosen.has(one));

    return h(
        'section',
        { class: `tracks${isPlain ? ' plain' : ''}`, 'data-key': 'tracks', 'aria-label': 'The jobs over time' },
        h(
            'div',
            { class: 'ruler', 'aria-hidden': 'true' },
            marks.map((mark) =>
                h('span', { style: `left:${((mark / whole) * 100).toFixed(2)}%`, 'data-key': mark }, h('b', {}, duration(from, from + mark).replace(/ 0[sm]$/, ''))),
            ),
            run.status === 'completed' ? null : h('i', { class: 'head-line', 'data-key': 'now', style: `left:${part(now).toFixed(2)}%` }),
        ),
        h(
            'ul',
            {},
            kept.map(({ job, ready, start, end, ghost }) => {
                const state = stateOf(job);
                const step = job.steps?.find(({ status }) => status === 'in_progress');
                const cuts = (job.steps ?? [])
                    .filter(({ completedAt }) => start && completedAt && completedAt < end)
                    .map(({ completedAt }) => ((completedAt - start) / (end - start)) * 100)
                    .filter((cut, index, all) => cut > 2 && cut < 98 && cut - (all[index - 1] ?? 0) > 2);
                const waitsTo = start ?? (job.held ? now : null);

                return h(
                    'li',
                    { 'data-key': job.id, class: `is-${state}` },
                    icon(state, 18),
                    h(
                        'span',
                        { class: 'text' },
                        base ? h('a', { href: `${base}/jobs/${encodeURIComponent(job.id)}` }, job.name) : h('strong', {}, job.name),
                        h('small', { title: job.held ?? step?.name }, sayJob(job)),
                    ),
                    h(
                        'span',
                        { class: 'track', 'aria-hidden': 'true' },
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
                    h('span', { class: 'time' }, spent(job)),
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
