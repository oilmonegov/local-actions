import { h } from './dom.js';

/* One picture and one word for each state. The first six are GitHub's own; "held" is ours. */

export const words = {
    queued: 'Queued',
    held: 'Held back',
    in_progress: 'Running',
    success: 'Passed',
    failure: 'Failed',
    cancelled: 'Cancelled',
    skipped: 'Skipped',
};

export const stateOf = ({ status, conclusion, held }) =>
    conclusion ?? (held && status !== 'completed' ? 'held' : status);

const path = (d, more = {}) => h('path', { d, pathLength: 1, ...more });

const drawings = {
    queued: () => [
        h('circle', { class: 'ring', cx: 8, cy: 8, r: 6.8 }),
        h('circle', { class: 'bead one', cx: 5, cy: 8, r: 1 }),
        h('circle', { class: 'bead two', cx: 8, cy: 8, r: 1 }),
        h('circle', { class: 'bead three', cx: 11, cy: 8, r: 1 }),
    ],
    held: () => [
        h('circle', { class: 'ring', cx: 8, cy: 8, r: 6.8 }),
        h('rect', { class: 'stop', x: 5.6, y: 5, width: 1.7, height: 6, rx: 0.8 }),
        h('rect', { class: 'stop', x: 8.7, y: 5, width: 1.7, height: 6, rx: 0.8 }),
    ],
    in_progress: () => [
        h('circle', { class: 'track', cx: 8, cy: 8, r: 6.8 }),
        h('circle', { class: 'arc', cx: 8, cy: 8, r: 6.8, pathLength: 100 }),
        h('circle', { class: 'dot', cx: 8, cy: 8, r: 2.6 }),
    ],
    success: () => [h('circle', { class: 'disc', cx: 8, cy: 8, r: 8 }), path('M4.7 8.3 7 10.6l4.4-4.9')],
    failure: () => [
        h('circle', { class: 'disc', cx: 8, cy: 8, r: 8 }),
        path('m5.5 5.5 5 5'),
        path('m10.5 5.5-5 5'),
    ],
    cancelled: () => [
        h('circle', { class: 'disc', cx: 8, cy: 8, r: 8 }),
        h('rect', { class: 'block', x: 5.3, y: 5.3, width: 5.4, height: 5.4, rx: 1 }),
    ],
    skipped: () => [
        h('circle', { class: 'ring', cx: 8, cy: 8, r: 6.8 }),
        path('m5 5.6 2.6 2.4L5 10.4'),
        path('m8.4 5.6 2.6 2.4-2.6 2.4'),
    ],
};

export function icon(state, size = 16) {
    return h(
        'svg',
        {
            'data-key': `icon-${state}`,
            class: `icon is-${state}`,
            viewBox: '0 0 16 16',
            width: size,
            height: size,
            role: 'img',
            'aria-label': words[state],
        },
        drawings[state](),
    );
}
