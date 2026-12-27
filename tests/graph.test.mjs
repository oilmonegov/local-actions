import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { routesOf, stopsBefore } from '../public/graph.js';
import { kindOf } from '../public/kinds.js';

const job = (id, ...needs) => ({ id, jobId: id, name: id, needs, caller: null, status: 'queued', conclusion: null });
const pairs = (jobs, width = 1100) => routesOf(jobs, width).lines.map(({ from, to }) => `${from}>${to}`);

test('a job that needs nothing starts at the beginning, and every need has its line', () => {
    assert.deepEqual(pairs([job('a'), job('b', 'a'), job('c', 'a', 'b')]), ['start>a', 'a>b', 'b>c']);
});

test('a need that goes by way of another job has no line of its own', () => {
    const jobs = [job('a'), job('b', 'a'), job('c', 'b'), job('d', 'a', 'c')];

    assert.deepEqual(stopsBefore(jobs[3], jobs).map(({ id }) => id), ['c']);
});

test('jobs that need each other in a circle do not hang the map', () => {
    assert.equal(routesOf([job('a', 'b'), job('b', 'a')], 1100).places.size, 3);
});

for (const width of [1100, 350]) {
    test(`at ${width} wide no two stops share a place, and all are on the map`, () => {
        const jobs = [...Array.from({ length: 14 }, (_, index) => job(`a${index}`)), job('b', 'a1', 'a2'), job('c', 'a0', 'b')];
        const { places, size } = routesOf(jobs, width);
        const all = [...places.values()];

        assert.equal(new Set(all.map(({ x, y }) => `${x} ${y}`)).size, 17);
        assert.ok(all.every(({ x, y }) => x > 0 && x < size.width && y > 0 && y < size.height));
    });
}

/** The way of a line as many small steps. */
function stepsOf(d) {
    const steps = [];
    let at = null;

    for (const [, kind, numbers] of d.matchAll(/([MLQ])([^MLQ]+)/g)) {
        const values = numbers.trim().split(/\s+/).map(Number);
        const to = values.slice(-2);

        for (let part = 0; part <= 1; part += 0.05) {
            const rest = 1 - part;
            steps.push(
                kind === 'M'
                    ? to
                    : [0, 1].map((axis) =>
                          kind === 'L' ? rest * at[axis] + part * to[axis] : rest * rest * at[axis] + 2 * rest * part * values[axis] + part * part * to[axis],
                      ),
            );
        }

        at = to;
    }

    return steps;
}

const shapes = {
    'side by side': [job('a'), job('b'), job('c', 'a', 'b'), job('d', 'a', 'b'), job('e', 'a', 'b'), job('f', 'c', 'd', 'e')],
    'past a column': [job('a'), job('z'), job('b', 'z'), job('y', 'z'), job('d', 'a', 'b', 'y')],
    'past three columns': [job('a'), job('b', 'a'), job('q'), job('c', 'b'), job('d', 'c'), job('e', 'd', 'q'), job('r', 'q', 'b')],
    'one to many': [job('a'), ...['b', 'c', 'd', 'e', 'f'].map((id) => job(id, 'a')), job('g', 'b', 'c'), job('h', 'd', 'e', 'f'), job('i', 'g', 'h')],
    'twelve at once': [...Array.from({ length: 12 }, (_, index) => job(`a${index}`)), job('b', 'a0', 'a5', 'a11'), job('c', 'a3'), job('d', 'b', 'c')],
};

for (const [name, jobs] of Object.entries(shapes)) {
    for (const width of [1100, 350]) {
        test(`no line runs over a stop that it has nothing to do with: ${name}, ${width} wide`, () => {
            const { lines, places, spot } = routesOf(jobs, width);

            for (const { from, to, d } of lines) {
                assert.ok(!d.includes('NaN'), d);

                for (const [id, { x, y }] of places) {
                    if (id !== from && id !== to) {
                        const near = Math.min(...stepsOf(d).map(([stepX, stepY]) => Math.hypot(stepX - x, stepY - y)));
                        assert.ok(near > spot / 2 + 2, `${from}>${to} comes within ${near.toFixed(0)} of ${id}`);
                    }
                }
            }
        });
    }
}

test('jobs that need the same jobs share one junction', () => {
    const { junctions, lines } = routesOf(shapes['side by side'], 1100);

    assert.equal(junctions.length, 2);
    assert.equal(lines.length, 2 + 2 + 3 + 3 + 1);
});

test('what a job does is guessed from its name', () => {
    const guess = (name) => kindOf({ name, jobId: 'job' });

    assert.deepEqual(['Browser tests', 'Tests (node 24)', 'Code style', 'Types', 'Build', 'Secrets', 'Something'].map(guess), ['browser', 'tests', 'style', 'types', 'build', 'security', 'other']);
});

test('the parts of UI SDK on the screen are the version that the package names', () => {
    const { devDependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    const notices = readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');

    assert.equal(devDependencies['@ui-sdk/web'], devDependencies['@ui-sdk/core']);
    assert.ok(notices.includes(devDependencies['@ui-sdk/web']));
});
