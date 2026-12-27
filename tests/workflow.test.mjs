import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { expandMatrix, planJobs, prepareWorkflow, readWorkflow, withDependents, withNeeds } from '../lib/workflow.mjs';

const read = (source) => readWorkflow(source, '.github/workflows/x.yml');

test('a step is named as GitHub names it', () => {
    const [{ steps }] = planJobs(read(`
jobs:
    one:
        steps:
            - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
            - uses: actions/setup-node@v7
            - run: |
                  npm ci
                  npm test
            - id: named
              name: By name
              run: echo hi
`));

    assert.deepEqual(
        steps.map(({ key, name }) => [key, name]),
        [
            ['--setup-job', 'Set up job'],
            ['0', 'Run actions/checkout@3d3c42e'],
            ['1', 'Run actions/setup-node@v7'],
            ['2', 'Run npm ci'],
            ['named', 'By name'],
            ['--complete-job', 'Complete job'],
        ],
    );
});

test('a workflow without a name is called by its file, and "on" may be written in three ways', () => {
    assert.equal(read('jobs: {}').name, '.github/workflows/x.yml');
    assert.deepEqual(Object.keys(read('on: push\njobs: {}').on), ['push']);
    assert.deepEqual(Object.keys(read('on: [push, pull_request]\njobs: {}').on), ['push', 'pull_request']);
    assert.deepEqual(read('on:\n  push:\n    branches: [main]\njobs: {}').on, { push: { branches: ['main'] } });
    assert.throws(() => read('name: nothing'), /no jobs/);
});

test('a matrix is every combination, with what is taken out and added', () => {
    assert.deepEqual(expandMatrix({ os: ['a', 'b'], node: [1, 2], exclude: [{ os: 'b', node: 1 }] }), [
        { os: 'a', node: 1 },
        { os: 'a', node: 2 },
        { os: 'b', node: 2 },
    ]);
    assert.deepEqual(
        expandMatrix({ node: [1, 2], include: [{ node: 2, extra: true }, { node: 3 }, { colour: 'red' }] }),
        [{ node: 1, colour: 'red' }, { node: 2, extra: true, colour: 'red' }, { node: 3 }],
    );
    assert.equal(expandMatrix('${{ fromJSON(needs.a.outputs.list) }}'), null);
});

test('each part of a matrix is a job of its own, with the name GitHub gives it', () => {
    const jobs = planJobs(read(`
jobs:
    test:
        strategy: { matrix: { node: [22, 24] } }
        steps: []
    named:
        name: On \${{ matrix.os }}
        strategy: { matrix: { os: [linux, mac] } }
        steps: []
`));

    assert.deepEqual(jobs.map(({ id, name }) => [id, name]), [
        ['test.1', 'test (22)'],
        ['test.2', 'test (24)'],
        ['named.1', 'On linux'],
        ['named.2', 'On mac'],
    ]);
});

test('the jobs of a reusable workflow in the repository are shown, and those of another are left open', () => {
    const called = read('jobs:\n  inner:\n    steps: [{ run: echo }]');
    const jobs = planJobs(
        read('jobs:\n  call: { uses: ./.github/workflows/re.yml, needs: [a] }\n  far: { uses: o/r/.github/workflows/x.yml@v1 }\n  a: { steps: [] }'),
        (path) => (path === '.github/workflows/re.yml' ? called : null),
    );

    assert.deepEqual(
        jobs.map(({ id, name, open, needs }) => [id, name, open, needs]),
        [
            ['call.inner', 'call / inner', false, ['a']],
            ['far', 'far', true, []],
            ['a', 'a', false, []],
        ],
    );
});

test('a workflow that calls itself does not go on for ever', () => {
    const self = read('jobs:\n  again: { uses: ./.github/workflows/x.yml }');

    assert.ok(planJobs(self, () => self).length >= 1);
});

test('the ports that services take of this computer are known', () => {
    const [{ ports }] = planJobs(read(`
jobs:
    db:
        services:
            mysql: { image: mysql, ports: ['3306:3306', '127.0.0.1:33061:33060/tcp', 6379] }
        steps: []
`));

    assert.deepEqual(ports, ['3306', '33061']);
});

test('choosing a job brings what it needs, and a failed one what waited for it', () => {
    const jobs = { a: {}, b: { needs: 'a' }, c: { needs: ['b'] }, d: {} };

    assert.deepEqual(withNeeds(jobs, ['b']), ['b', 'a']);
    assert.deepEqual(withNeeds(jobs, ['nothing']), []);
    assert.deepEqual(withDependents(jobs, ['b']), ['b', 'c']);
});

test('what act is given has a name of our own, and the workflow does not notice', () => {
    const text = prepareWorkflow(
        `name: ci
on: push
jobs:
    a:
        if: github.workflow == 'ci' && github.workflow_ref != ''
        steps:
            - run: echo "\${{ github.workflow }} github.workflow"
              env: { VERSION: 3.10 }
    call:
        uses: ./.github/workflows/re.yml
    gone:
        steps: []
`,
        { runName: 'app-1a2b3c 7 ci', name: 'ci', only: ['a', 'call'] },
    );
    const made = parse(text);

    assert.equal(made.name, 'app-1a2b3c 7 ci');
    assert.deepEqual(Object.keys(made.jobs), ['a', 'call']);
    assert.equal(made.jobs.a.if, "'ci' == 'ci' && github.workflow_ref != ''");
    assert.equal(made.jobs.a.steps[0].run, `echo "\${{ 'ci' }} github.workflow"`);
    assert.match(text, /3\.10/);
    // Containers of a called workflow are named after the job that calls it.
    assert.equal(made.jobs.call.name, 'app-1a2b3c 7 ci/call');
});

test('a job can be left out though another one repeats a part of it, and numbers stay as written', () => {
    const source = 'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    env: &env { VERSION: 3.10, DEEP: &deep { x: 1 } }\n    steps: []\n  b:\n    runs-on: ubuntu-latest\n    env: *env\n    steps: [{ run: echo, env: *deep }]\n';
    const text = prepareWorkflow(source, { runName: 'x 1 ci', name: 'ci', only: ['b'] });

    assert.match(text, /VERSION: 3\.10/);
    assert.ok(!text.includes('*') && !/^  a:/m.test(text), text);
});

test('an empty job is said, and does not break the rest', () => {
    assert.throws(() => readWorkflow('on: push\njobs: { a: }', 'x.yml'), /"a" is empty/);
    assert.throws(() => readWorkflow('on: push\njobs:', 'x.yml'), /no jobs/);
});
