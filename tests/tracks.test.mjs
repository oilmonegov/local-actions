import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folded } from '../public/graph.js';
import { scheduleOf } from '../public/tracks.js';

const job = (id, needs, more = {}) => ({ id, needs, status: 'queued', conclusion: null, startedAt: null, completedAt: null, ...more });
const done = (from, to, conclusion = 'success') => ({ status: 'completed', conclusion, startedAt: from, completedAt: to });
const run = (jobs, more = {}) => ({ status: 'in_progress', startedAt: 1_000, completedAt: null, jobs, typical: {}, ...more });

test('what is still to come is drawn after what it needs, as long as it usually takes', () => {
    const { jobs, to } = scheduleOf(
        run([job('a', [], done(1_000, 11_000)), job('b', ['a'], { status: 'in_progress', startedAt: 11_000 }), job('c', ['b'])], {
            typical: { a: 10_000, b: 20_000, c: 5_000 },
        }),
        21_000,
    );

    assert.deepEqual(jobs.map(({ ghost }) => ghost), [null, [21_000, 31_000], [31_000, 36_000]]);
    assert.ok(to >= 36_000);
});

test('a job that takes longer than ever never ends in the past', () => {
    const { jobs, to } = scheduleOf(run([job('a', [], { status: 'in_progress', startedAt: 1_000 })], { typical: { a: 2_000 } }), 60_000);

    assert.deepEqual(jobs[0].ghost, [60_000, 60_000]);
    assert.ok(to > 60_000);
});

test('a first run has nothing to go by, and promises nothing', () => {
    const { jobs } = scheduleOf(run([job('a', [], { status: 'in_progress', startedAt: 1_000 }), job('b', ['a'])]), 5_000);

    assert.deepEqual(jobs.map(({ ghost }) => ghost), [null, null]);
});

test('a job that is held back waits from when it could have gone', () => {
    const { jobs } = scheduleOf(
        run([job('a', [], done(1_000, 4_000)), job('b', ['a'], { held: 'No room', startedAt: 5_000, status: 'in_progress' })]),
        9_000,
    );

    assert.equal(jobs[1].ready, 4_000);
    assert.equal(jobs[1].start, null);
});

test('a run that is over ends where it ended, and jobs that need each other in a ring do not hang', () => {
    const over = scheduleOf(run([job('a', [], done(1_000, 4_000, 'failure')), job('b', ['a'], { status: 'completed', conclusion: 'skipped' })], { status: 'completed', completedAt: 4_000 }), 99_000);
    assert.equal(over.to, 4_000);
    assert.equal(over.jobs[1].start, null);

    assert.equal(scheduleOf(run([job('a', ['b']), job('b', ['a'])], { typical: { a: 1, b: 1 } }), 5_000).jobs.length, 2);
});

test('a large matrix is one box that shows its worst leg, and a small one stays apart', () => {
    const legs = Array.from({ length: 20 }, (_, index) => ({ ...job(`t.${index}`, [], done(1_000, 2_000 + index)), jobId: 't', name: `Tests (${index})` }));
    legs[13].conclusion = 'failure';
    const [box, ...rest] = folded([...legs, { ...job('u.1', ['t']), jobId: 'u' }, { ...job('u.2', ['t']), jobId: 'u' }]);

    assert.equal(rest.length, 2);
    assert.deepEqual([box.name, box.conclusion, box.first, box.legs.length, box.completedAt], ['Tests', 'failure', 't.13', 20, 2_019]);
});
