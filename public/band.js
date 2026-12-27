import { h } from './dom.js';
import { icon, stateOf } from './icons.js';
import { progressOf, verdict } from './say.js';
import { spent } from './time.js';

/* The top of the screen. It is filled with the colour of the state, so that it can be read from across the room. */

/** What the screen shows for a run: its state, or "held" when it goes on but nothing in it can move. */
export function fieldOf(run) {
    const state = stateOf(run);
    const isStuck =
        state === 'in_progress' &&
        run.jobs.some(({ held }) => held) &&
        !run.jobs.some((job) => stateOf(job) === 'in_progress');

    return isStuck ? 'held' : state;
}

/** "1m 15s", with the units small. */
const clock = (text) =>
    h(
        'strong',
        { class: 'clock' },
        text.split(' ').map((part) => h('span', {}, part.slice(0, -1), h('small', {}, part.slice(-1)))),
    );

export function band(run, { title, about, more = null, note, actions, isSmall = false }, ...children) {
    const field = fieldOf(run);

    return h(
        'section',
        { class: `band${isSmall ? ' small' : ''}`, 'data-field': field, 'data-key': `band-${run.number}` },
        // A new one for each state: it runs over the colour of the state before.
        h('i', { class: 'flood', 'data-key': `flood-${field}`, 'aria-hidden': 'true' }),
        h(
            'header',
            {},
            h('p', { class: 'about' }, icon(field, 22), h('span', {}, about)),
            title,
            more ? h('p', { class: 'more-words' }, more) : null,
            spent(run) ? h('p', { class: 'took' }, clock(spent(run)), note ? h('span', {}, note) : null) : null,
            h('div', { class: 'actions' }, actions),
        ),
        ...children,
    );
}

/** The same in one line, for the bar at the top once the band has scrolled away. */
export const dock = (run) => [
    icon(fieldOf(run), 18),
    h('strong', {}, verdict(run)),
    h('span', { class: 'what' }, run.title),
    h('span', { class: 'time' }, spent(run)),
    h('i', { class: 'progress', 'aria-hidden': 'true', style: `--done:${(progressOf(run) * 100).toFixed(1)}%` }),
];
