import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mostRuns, brokenTests, detail, explain, lastWord, left, list, sayComputer, progressOf, sayStep, verdict, ordinal, whyQueued } from '../public/say.js';

const NOW = 100_000;
const job = (name, state, more = {}) => ({
    id: name, name, needs: [], steps: [], startedAt: 10_000, completedAt: null,
    ...(['success', 'failure', 'skipped', 'cancelled'].includes(state) ? { status: 'completed', conclusion: state, completedAt: 20_000 } : { status: state, conclusion: null }),
    ...more,
});
const run = (jobs, more = {}) => ({ status: 'in_progress', conclusion: null, startedAt: 10_000, completedAt: null, jobs, typical: {}, ...more });
const over = (conclusion, jobs) => run(jobs, { status: 'completed', conclusion, completedAt: 20_000 });

test('the verdict answers how it is going', () => {
    const busy = job('Tests', 'in_progress');

    assert.equal(verdict(run([busy], { typical: { Tests: 210_000 } }), NOW), 'Going well, about 2 minutes left');
    assert.equal(verdict(run([busy, job('Lint', 'success')]), NOW), 'Going well, 1 of 2 done');
    assert.equal(verdict(run([busy], { typical: { Tests: 20_000 } }), NOW), 'Taking longer than usual');
    assert.equal(verdict(run([busy, job('Lint', 'failure')]), NOW), 'Lint failed, the rest goes on');
    assert.equal(verdict(run([job('Tests', 'queued', { held: 'Docker is full.' })]), NOW), 'Ready, but waiting for room');
    assert.equal(verdict(run([]), NOW), 'Getting ready');
    assert.equal(verdict(over('success', [job('A', 'success'), job('B', 'success')])), 'All 2 jobs passed');
    assert.equal(verdict(over('success', [job('A', 'success')])), 'A passed');
    assert.equal(verdict(over('success', [job('A', 'skipped')])), 'There was nothing to do');
    assert.equal(verdict(over('failure', [job('A', 'failure'), job('B', 'failure'), job('C', 'success')])), '2 of 3 jobs failed');
    assert.equal(verdict(over('failure', [])), 'It could not finish');
});

test('a skipped job is never counted as passed', () => {
    const one = over('success', [job('A', 'success'), job('B', 'success'), job('mac', 'skipped')]);

    assert.equal(verdict(one), 'All 2 jobs passed');
    assert.match(detail(one), /mac did not run/);
});

test('the detail says what broke, and what did not run because of it', () => {
    const steps = [{ name: 'Run the checks', conclusion: 'failure', status: 'completed' }];
    const text = detail(over('failure', [job('Tests', 'failure', { steps }), job('Lint', 'success'), job('Build', 'skipped', { needs: ['Tests'] }), job('mac', 'skipped')]));

    assert.equal(text, 'It broke at “Run the checks”. Lint passed. Build did not run because of it. mac did not run.');
});

test('time that is left is only promised when it is known', () => {
    assert.equal(left(run([job('A', 'in_progress'), job('new', 'queued')], { typical: { A: 1 } }), NOW), null);
});

test('steps are said in words, and names that people gave are kept', () => {
    const say = (name) => sayStep({ name });

    assert.equal(say('Run actions/checkout@v7'), 'Getting the code');
    assert.equal(say('Run shivammathur/setup-php@v2'), 'Setting up PHP');
    assert.equal(say('Run actions/setup-elixir@v1'), 'Setting up elixir');
    assert.equal(say('Run npm ci'), 'Installing packages');
    assert.equal(say('Run npm test\necho done'), 'Running npm test');
    assert.equal(say('Post Run actions/checkout@v7'), 'Cleaning up');
    assert.equal(say('Check the prices'), 'Check the prices');
});

test('known causes are explained, and nothing is guessed', () => {
    const what = (...lines) => explain(lines)?.what ?? null;

    assert.equal(what('bash: line 1: pnpm: command not found'), 'The machine has no “pnpm”.');
    assert.equal(what('/var/run/act/workflow/2.sh: line 3: terraform: command not found'), 'The machine has no “terraform”.');
    assert.equal(what('sh: 1: jq: not found'), 'The machine has no “jq”.');
    assert.equal(what("exitcode '137': failure"), 'It ran out of memory.');
    assert.match(what('Cannot connect to the Docker daemon at unix:///var/run/docker.sock'), /Docker/);
    assert.match(what('getaddrinfo EAI_AGAIN registry.npmjs.org'), /internet/);
    for (const line of ['curl: (28) Resolving timed out after 10000 milliseconds', 'dial tcp 140.82.121.5:443: i/o timeout', 'ConnectTimeoutError: Connect Timeout Error']) {
        assert.match(what(line), /internet/);
    }

    assert.equal(what('AssertionError: expected 1 to be 2', "exitcode '1': failure"), null);
    assert.equal(what('Error: 404: page not found'), null);
    assert.equal(what('User: not found'), null);
});

test('lists stay short, and the computer is described by what matters most', () => {
    assert.equal(list(['a', 'b', 'c', 'd', 'e']), 'a, b and 3 more');
    assert.equal(list(['a', 'b']), 'a and b');
    const docker = { memoryTotal: 8, memoryFree: 4, busy: 0.2 };
    assert.match(sayComputer({ docker, host: { heat: 0, pressure: 1 } }), /fine, with room/);
    assert.match(sayComputer({ docker, host: { heat: 0, pressure: 2, isShort: false } }), /fine, with room/);
    assert.match(sayComputer({ docker, host: { heat: 0, pressure: 2, isShort: true } }), /short of memory/);
    assert.match(sayComputer({ docker, host: { heat: 2, pressure: 4 } }), /hot/);
    assert.match(sayComputer({ docker: { ...docker, memoryFree: 1 }, host: null }), /short of memory/);
});

test('a tool may say it in its own words, and good news is never taken for bad', () => {
    assert.equal(lastWord(['Ran 484 rules on 12 files: 11 findings.', "exitcode '1': failure"]), 'Ran 484 rules on 12 files: 11 findings.');
    assert.equal(lastWord(['ok', 'All done, 0 errors', '│ x │ failed │ ', '└───┘ failed']), null);
    assert.equal(lastWord(['x'.repeat(200) + ' failed']), null);
    assert.match(explain(['Bind for 0.0.0.0:3306 failed: port is already allocated']).what, /port/);
});

test('how far a run is goes by the times before, and is never full while it runs', () => {
    const job = (id, more) => ({ id, name: id, needs: [], status: 'in_progress', conclusion: null, startedAt: 1_000, completedAt: null, ...more });
    const going = { status: 'in_progress', startedAt: 1_000, jobs: [job('a')], typical: { a: 100_000 } };

    assert.equal(progressOf(going, 26_000), 0.25);
    assert.equal(progressOf(going, 900_000), 0.97);
    assert.equal(progressOf({ ...going, typical: {}, jobs: [job('a'), job('b', { status: 'completed', conclusion: 'success', completedAt: 1_005 })] }, 1_010), 0.5);
    assert.equal(progressOf({ ...going, status: 'completed' }), 1);
});

test('the test that broke is named, once', () => {
    const tests = (...names) => ({ kind: 'tests', items: names.map((name) => ({ name, state: 'failure' })) });

    assert.equal(brokenTests([tests('adds'), { kind: 'text', items: [] }, tests('adds')]), '“adds” failed.');
    assert.equal(brokenTests([tests('adds', 'divides')]), '2 tests failed.');
    assert.equal(brokenTests([]), null);
    assert.equal(lastWord(['It failed badly', '    expected: 0.25,']), 'It failed badly');
});

const waits = (file = 'ci.yml') => run([], { number: 50, file, branch: 'x', status: 'queued' });
const going = (number, file, ...held) => run(held.map((text, at) => job(`j${at}`, 'queued', { held: text })), { number, file, branch: 'x' });
const elsewhere = (number) => ({ ...going(number, 'ci.yml'), branch: `other-${number}` });
const machine = (jobs = 2, paused = false) => ({ paused, budget: { jobs } });
const hot = 'The computer is hot. Waiting for it to cool down.';
const turn = 'Waits for its turn.';

test('a queued run says why it waits, the first reason that holds', () => {
    assert.equal(whyQueued(waits(), [], machine()), 'It is about to start.');
    assert.equal(whyQueued(waits(), [going(48, 'other.yml')], machine()), 'It is about to start.');
    assert.equal(whyQueued(waits(), [going(48, 'ci.yml')], machine()), 'Run 48 of the same workflow and branch is running.');
    assert.equal(whyQueued(waits(), [elsewhere(48)], machine()), 'It is about to start.');
    // Two hold at once.
    assert.equal(whyQueued(waits(), [going(48, 'ci.yml', hot)], machine(2, true)), 'The queue is on hold.');
    assert.equal(whyQueued(waits(), [going(48, 'ci.yml')], machine(1)), 'Run 48 of the same workflow and branch is running.');
});

test('a queued run says how many runs go at a time, for each budget', () => {
    for (const [jobs, most, reason] of [[1, 1, 'One run goes at a time.'], [2, 2, '2 runs go at a time.'], [3, 3, '3 runs go at a time.'], ['auto', 4, '4 runs go at a time.']]) {
        const running = Array.from({ length: most }, (_, at) => elsewhere(at + 1));

        assert.equal(mostRuns(jobs), most);
        assert.equal(whyQueued(waits(), running, machine(jobs)), reason);
        assert.equal(whyQueued(waits(), running.slice(1), machine(jobs)), 'It is about to start.');
    }
});

test('a queued run also says what holds back the run it waits for', () => {
    const memory = 'This job needs about 2.3 GB, and Docker has 2.6 GB free.';
    const same = 'Run 48 of the same workflow and branch is running.';

    assert.equal(
        whyQueued(waits(), [going(47, 'a.yml'), going(48, 'b.yml', hot)], machine()),
        '2 runs go at a time. Run 48 waits: the computer is hot. Waiting for it to cool down.',
    );
    assert.equal(whyQueued(waits(), [going(47, 'a.yml', memory), going(48, 'ci.yml', turn, memory)], machine()), `${same} Run 48 waits: this job needs about 2.3 GB, and Docker has 2.6 GB free.`);
    assert.equal(whyQueued(waits(), [going(48, 'a.yml', 'One job goes at a time.')], machine(1)), 'One run goes at a time. Run 48 waits: one job goes at a time.');
    // "Waits for its turn." gives way to what another running run says, or to nothing.
    assert.equal(whyQueued(waits(), [going(47, 'a.yml', hot), going(48, 'ci.yml', turn)], machine()), `${same} Run 47 waits: the computer is hot. Waiting for it to cool down.`);
    assert.equal(whyQueued(waits(), [going(48, 'ci.yml', turn)], machine()), same);
    assert.equal(whyQueued(waits(), [going(47, 'a.yml', hot), going(48, 'ci.yml', null)], machine()), same);
    assert.equal(whyQueued(waits(), [going(48, 'ci.yml', hot)], machine(2, true)), 'The queue is on hold.');
});

test('places are said the English way', () => {
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '111th']);
});
