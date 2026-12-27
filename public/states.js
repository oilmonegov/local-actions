import { band } from './band.js';
import { h } from './dom.js';
import { graph } from './graph.js';
import { icon, words } from './icons.js';
import { detail, verdict } from './say.js';
import { tracks } from './tracks.js';

/* Every state on one page, and an example run that goes through them. Nothing here is a real run. */

const meanings = {
    queued: 'In the queue. You can put it first, or take it out.',
    held: 'Ready to go, but the computer has no room for it yet. It says what it waits for.',
    in_progress: 'Its container is working now.',
    success: 'Every step passed.',
    failure: 'A step failed. The steps after it did not run.',
    cancelled: 'Stopped by you, or by a newer commit on the same branch.',
    skipped: 'Its condition said it was not needed, or it needs a machine that we do not have.',
};

export function statesPage(run, width, onPlay) {
    return h(
        'div',
        { class: 'all-states', 'data-key': 'states' },
        h('h1', { class: 'unseen' }, 'States'),
        h(
            'ul',
            { class: 'tiles' },
            Object.entries(meanings).map(([state, meaning]) =>
                h('li', { 'data-field': state }, icon(state, 84), h('h2', {}, words[state]), h('p', {}, meaning)),
            ),
        ),
        band(
            run,
            {
                title: h('h2', {}, verdict(run)),
                about: [h('strong', {}, 'An example.'), ' It is drawn, not run. Each job ends in another way.'],
                more: detail(run),
                actions: h('button', { class: 'button', type: 'button', onclick: onPlay }, 'Play again'),
            },
            graph(run, { width }),
            tracks(run, { isNarrow: width < 640 }),
        ),
    );
}

const steps = ['Set up job', 'Checkout', 'Install packages', 'Run the checks', 'Complete job'];

/** Name, ending, seconds of start and end, what it needs, and the seconds for which it is held back. */
const plan = {
    install: ['Install', 'success', 1, 4, []],
    lint: ['Code style', 'success', 4, 7, ['install']],
    tests: ['Tests', 'failure', 4, 10, ['install']],
    browser: ['Browser tests', 'cancelled', 7, 11, ['install'], 4],
    release: ['Release', 'skipped', 11, 11, ['lint', 'tests', 'browser']],
};
const END = 11;

export const EXAMPLE_LASTS = (END + 1) * 1000;

/** The example as it stands so many seconds after its start. */
export function exampleAt(startedAt, now = Date.now()) {
    const passed = (now - startedAt) / 1000;
    const at = (seconds) => startedAt + seconds * 1000;
    const jobs = Object.entries(plan).map(([id, [name, ending, from, to, needs, heldFrom]]) => {
        const isOver = passed >= to;
        const isHeld = heldFrom !== undefined && passed >= heldFrom && passed < from;
        const status = isOver ? 'completed' : passed >= from ? 'in_progress' : 'queued';
        const current = Math.min(steps.length - 1, Math.floor(((passed - from) / (to - from || 1)) * steps.length));

        return {
            id,
            name,
            needs,
            status,
            held: isHeld ? 'Needs about 2 GB of memory' : null,
            conclusion: isOver ? ending : null,
            startedAt: passed >= from ? at(from) : null,
            completedAt: isOver ? at(to) : null,
            steps: steps.map((step, index) => ({
                key: String(index),
                name: step,
                status: status === 'in_progress' && index === current ? 'in_progress' : 'queued',
                conclusion: null,
            })),
        };
    });
    const isOver = passed >= END;

    return {
        number: 0,
        event: 'pull_request',
        branch: 'feature/example',
        base: 'main',
        status: passed < 1 ? 'queued' : isOver ? 'completed' : 'in_progress',
        conclusion: isOver ? 'failure' : null,
        startedAt: passed < 1 ? null : at(1),
        completedAt: isOver ? at(END) : null,
        jobs,
        typical: { install: 3_000, lint: 3_000, tests: 6_000, browser: 6_000 },
    };
}
