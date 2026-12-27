import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEntry, finishRun, newJob, typicalTimes, usualMemory } from '../lib/run.mjs';

const plan = {
    id: 'tests',
    name: 'Tests',
    steps: [
        { key: '--setup-job', name: 'Set up job' },
        { key: '0', name: 'Checkout' },
        { key: '1', name: 'Pest', command: 'vendor/bin/pest' },
        { key: '--complete-job', name: 'Complete job' },
    ],
};
const newRun = (...ids) => ({
    status: 'in_progress',
    conclusion: null,
    annotations: [],
    jobs: (ids.length ? ids : ['tests']).map((id) => newJob({ ...plan, id })),
});
const line = (more) => ({
    jobID: 'tests',
    stage: 'Main',
    time: '2026-12-27T08:00:00Z',
    raw_output: true,
    msg: 'hello\n',
    ...more,
});
const states = (run) =>
    run.jobs[0].steps.map(({ conclusion, status }) => conclusion ?? status);

test('a job and its step start with their first line', () => {
    const run = newRun();
    const added = applyEntry(run, line({ stepID: ['0'] }));

    assert.equal(run.jobs[0].status, 'in_progress');
    assert.deepEqual(states(run), [
        'queued',
        'in_progress',
        'queued',
        'queued',
    ]);
    assert.equal(added.text, 'hello');
});

test('a failed step fails the job and skips the steps after it', () => {
    const run = newRun();
    applyEntry(run, line({ stepid: ['--setup-job'], stepResult: 'success' }));
    applyEntry(run, line({ stepID: ['0'], stepResult: 'failure' }));
    applyEntry(run, line({ jobResult: 'failure' }));
    finishRun(run, { exitCode: 1 });

    assert.deepEqual(states(run), ['success', 'failure', 'skipped', 'skipped']);
    assert.equal(run.jobs[0].conclusion, 'failure');
    assert.equal(run.conclusion, 'failure');
});

test('what follows a step is a step of its own, before the last', () => {
    const run = newRun();
    applyEntry(run, line({ stepID: ['0'], stepResult: 'success' }));
    applyEntry(run, line({ stepID: ['0'], stage: 'Post' }));

    assert.deepEqual(
        run.jobs[0].steps.map(({ name }) => name),
        ['Set up job', 'Checkout', 'Pest', 'Post Checkout', 'Complete job'],
    );
    assert.equal(run.jobs[0].steps[1].conclusion, 'success');
});

test('errors, warnings and notices become annotations', () => {
    const run = newRun();
    applyEntry(
        run,
        line({
            stepID: ['0'],
            raw_output: false,
            msg: '  ❗  ::notice::Not set up',
            raw: '::notice title=Hi::Not set up\n',
        }),
    );

    assert.deepEqual(run.annotations, [
        { level: 'notice', message: 'Not set up', job: 'tests' },
    ]);
});

test('hidden values and the talk with Docker stay out of the log', () => {
    const run = newRun();

    assert.equal(
        applyEntry(
            run,
            line({ stepID: ['0'], raw_output: false, raw: '::add-mask::***' }),
        ),
        null,
    );
    assert.equal(
        applyEntry(
            run,
            line({ stepID: ['0'], raw_output: false, msg: 'docker exec' }),
        ),
        null,
    );
});

test('a job that never started was skipped, and the run still passes', () => {
    const run = newRun('tests', 'mutation');
    applyEntry(run, line({ jobResult: 'success' }));
    finishRun(run);

    assert.deepEqual(
        run.jobs.map(({ conclusion }) => conclusion),
        ['success', 'skipped'],
    );
    assert.equal(run.conclusion, 'success');
});

test('a run in which nothing was checked is never a pass', () => {
    const run = newRun();
    finishRun(run);

    assert.equal(run.conclusion, 'skipped');
});

test('a program that breaks fails the jobs it did not finish', () => {
    const run = newRun('tests', 'mutation');
    applyEntry(run, line({ stepID: ['0'] }));
    finishRun(run, { exitCode: 137 });

    assert.deepEqual(
        run.jobs.map(({ conclusion }) => conclusion),
        ['failure', 'failure'],
    );
    assert.equal(run.conclusion, 'failure');
});

test('a program that ends well with a job half done is a failure', () => {
    const run = newRun();
    applyEntry(run, line({ stepID: ['0'] }));
    finishRun(run);

    assert.equal(run.conclusion, 'failure');
});

test('cancelling marks what was running and what was waiting', () => {
    const run = newRun('tests', 'mutation');
    applyEntry(run, line({ stepID: ['0'] }));
    finishRun(run, { cancelled: true, exitCode: 1 });

    assert.deepEqual(
        run.jobs.map(({ conclusion }) => conclusion),
        ['cancelled', 'cancelled'],
    );
    assert.equal(run.conclusion, 'cancelled');
});

test('what act stops because of a cancel is not a failure', () => {
    const run = newRun('tests');
    applyEntry(run, line({ stepID: ['0'] }));
    run.cancelling = true;
    applyEntry(run, line({ stepID: ['0'], stepResult: 'failure' }));
    applyEntry(run, line({ jobResult: 'failure' }));
    finishRun(run, { cancelled: true, exitCode: 1 });

    assert.deepEqual(states(run).slice(0, 2), ['skipped', 'cancelled']);
    assert.equal(run.jobs[0].conclusion, 'cancelled');
});

test('the usual time is the middle one of the last passes', () => {
    const runs = [10, 30, 20].map((time) => ({
        workflow: 'ci',
        jobs: [
            {
                id: 'tests',
                conclusion: 'success',
                startedAt: 0,
                completedAt: time,
            },
        ],
    }));
    runs.push({
        workflow: 'ci',
        jobs: [
            {
                id: 'tests',
                conclusion: 'failure',
                startedAt: 0,
                completedAt: 1,
            },
        ],
    });

    assert.deepEqual(typicalTimes(runs, 'ci'), { tests: 20 });
});

const matrixRun = (...plans) => ({ ...newRun(), actName: 'app 7 CI', jobs: plans.map((more) => newJob({ ...plan, ...more })) });

test('the two halves of a matrix are kept apart', () => {
    const run = matrixRun(
        { id: 'build.1', jobId: 'build', matrix: { node: 20 } },
        { id: 'build.2', jobId: 'build', matrix: { node: 22, extra: 'yes' } },
    );
    const from = (matrix, more) => line({ jobID: 'build', job: `app 7 CI/Build-${matrix.node}   `, matrix, ...more });
    applyEntry(run, from({ node: 20 }, { jobResult: 'failure' }));
    applyEntry(run, from({ extra: 'yes', node: 22 }, { jobResult: 'success' }));

    assert.deepEqual(run.jobs.map(({ conclusion }) => conclusion), ['failure', 'success']);
    assert.equal(run.jobs[0].actName, 'app 7 CI/Build-20');
});

test('a matrix that is only known while running takes its place, and more beside it', () => {
    const run = matrixRun({ id: 'build', jobId: 'build', name: 'build', open: true }, { id: 'last', jobId: 'last' });

    for (const node of [1, 2, 3]) {
        applyEntry(run, line({ jobID: 'build', job: `app 7 CI/build-${node}`, matrix: { node }, stepID: ['0'] }));
    }

    assert.equal(run.jobs.length, 4);
    assert.equal(new Set(run.jobs.map(({ id }) => id)).size, 4);
    assert.deepEqual(run.jobs.filter(({ jobId }) => jobId === 'build').map(({ name }) => name).sort(), ['build (1)', 'build (2)', 'build (3)']);
    assert.equal(run.jobs.at(-1).id, 'last');
});

test('the jobs of a called workflow are found by the job that calls it', () => {
    const run = matrixRun(
        { id: 'inner', jobId: 'inner' },
        { id: 'call.inner', jobId: 'inner', caller: 'call', within: 'call', name: 'call / inner' },
        { id: 'far', jobId: 'far', caller: 'far', within: 'far', name: 'far', open: true },
    );
    applyEntry(run, line({ jobID: 'inner', job: 'app 7 CI/call/Reuse/inner', jobResult: 'success' }));

    // act says the name of the calling job, which carries ours in front.
    assert.deepEqual(run.jobs.map(({ conclusion }) => conclusion), [null, 'success', null]);
});

test('a job for another system is skipped, and says so', () => {
    const run = newRun();
    applyEntry(run, line({ raw_output: false, msg: '🚧  Skipping unsupported platform -- Try running with `-P macos-latest=...`' }));
    finishRun(run);

    assert.equal(run.jobs[0].conclusion, 'skipped');
    assert.match(run.annotations[0].message, /Not checked/);
    assert.equal(run.conclusion, 'skipped');
});

test('what waited for a failed job was skipped, and did not fail', () => {
    const run = newRun('tests', 'after');
    applyEntry(run, line({ jobResult: 'failure' }));
    finishRun(run, { exitCode: 1 });

    assert.deepEqual(run.jobs.map(({ conclusion }) => conclusion), ['failure', 'skipped']);
    assert.equal(run.conclusion, 'failure');
});

test('the memory a job took is remembered at its highest', () => {
    const past = (peakMemory) => ({ workflow: 'ci', jobs: [{ jobId: 'a', peakMemory }] });

    assert.equal(usualMemory([past(5), past(9), past(null)], 'ci', 'a'), 9);
    assert.equal(usualMemory([past(5)], 'ci', 'b'), null);
});
