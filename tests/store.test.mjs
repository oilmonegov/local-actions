import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { test } from 'node:test';
import { Store } from '../lib/store.mjs';
import { temporary } from './helpers.mjs';

const run = (number, more = {}) => ({
    number, workflow: 'ci', branch: 'main', headSha: 'a', status: 'completed', conclusion: 'success', createdAt: number, jobs: [], ...more,
});

test('runs, logs, settings and the queue are there after a restart', (t) => {
    const folder = temporary(t);
    const store = new Store(folder);
    const waiting = run(1, { status: 'queued', conclusion: null, place: 5 });
    store.add(waiting);
    store.addLines(waiting, 'tests', '0', 0, [{ time: 1, text: 'it’s "here"' }, { time: 2, text: '' }]);
    store.set('watch', ['main']);
    store.set('paused', true);
    store.close();

    const again = new Store(folder);
    t.after(() => again.close());
    assert.deepEqual(again.runs, [waiting]);
    assert.deepEqual(again.readLines(waiting, 'tests', '0').lines, [{ time: 1, text: 'it’s "here"' }, { time: 2, text: '' }]);
    assert.deepEqual(again.setting('watch'), ['main']);
    assert.equal(again.setting('paused'), true);
    assert.equal(again.setting('jobs', 2), 2);
    assert.equal(again.nextNumber, 2);
});

test('a long log is read from its end, or from a place', (t) => {
    const store = new Store(temporary(t));
    t.after(() => store.close());
    store.add(run(1));
    store.addLines(run(1), 'a', '0', 0, Array.from({ length: 50 }, (_, n) => ({ time: n, text: String(n) })));

    const end = store.readLines(run(1), 'a', '0', { limit: 3 });
    assert.deepEqual([end.from, end.lines.map(({ text }) => text)], [47, ['47', '48', '49']]);
    assert.equal(store.readLines(run(1), 'a', '0', { from: 0, limit: 47 }).lines.length, 47);
});

test('only the last runs are kept, with their logs and files, and never one that still runs', (t) => {
    const store = new Store(temporary(t), 2);
    t.after(() => store.close());
    store.add(run(1, { status: 'in_progress', conclusion: null }));
    store.add(run(2));
    store.addLines(run(2), 'a', '0', 0, [{ time: 1, text: 'gone' }]);
    mkdirSync(store.artifactFolder(run(2)), { recursive: true });
    store.add(run(3));
    store.add(run(4));

    assert.deepEqual(store.runs.map(({ number }) => number), [4, 3, 1]);
    assert.equal(store.countLines(run(2), 'a', '0'), 0);
    assert.ok(!existsSync(store.artifactFolder(run(2))));
});
