import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { routesOf, stopsBefore } from '../public/graph.js';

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

test('a line that passes a column keeps clear of the stop that is in its way', () => {
    // Between a and d stands b, on the height of a, so the line leaves that height before it.
    const { lines, places } = routesOf([job('a'), job('z'), job('b', 'z'), job('y', 'z'), job('d', 'a', 'b', 'y')], 1100);
    assert.equal(places.get('a').y, places.get('b').y);
    const { d } = lines.find(({ from, to }) => from === 'a' && to === 'd');
    const turns = Number(d.match(/H([\d.]+)/)[1]);

    assert.ok(turns < places.get('b').x, d);
});

test('the parts of UI SDK on the screen are the version that the package names', () => {
    const { devDependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    const notices = readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');

    assert.equal(devDependencies['@ui-sdk/web'], devDependencies['@ui-sdk/core']);
    assert.ok(notices.includes(devDependencies['@ui-sdk/web']));
});
