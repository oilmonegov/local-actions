import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, isBranch } from '../lib/app.mjs';
import { defaults } from '../lib/config.mjs';
import { Runner } from '../lib/runner.mjs';
import { Store } from '../lib/store.mjs';
import { commit, git, temporary } from './helpers.mjs';

const ci = `name: ci
on: { push: { branches: [main] }, pull_request: {} }
jobs:
    a: { runs-on: ubuntu-latest, steps: [{ run: echo }] }
    b: { needs: a, runs-on: ubuntu-latest, steps: [{ run: echo }] }
`;
const files = {
    '.github/workflows/ci.yml': ci,
    '.local-actions/workflows/only-here.yml': 'on: pull_request\njobs: { x: { runs-on: ubuntu-latest, steps: [{ run: echo }] } }',
    '.github/workflows/nightly.yml': 'name: nightly\non: { schedule: [{ cron: "0 0 * * *" }] }\njobs: { y: { runs-on: ubuntu-latest, steps: [] } }',
};

/** A repository with a remote, and a runner whose queue is on hold: nothing here needs Docker. */
async function setUp(t, { config = {}, github = null, reporter = null } = {}) {
    const folder = temporary(t);
    git(folder, 'init', '--quiet', '--bare', '--initial-branch=main', 'origin.git');
    git(folder, 'init', '--quiet', '--initial-branch=main', 'app');
    const app = join(folder, 'app');
    git(app, 'remote', 'add', 'origin', join(folder, 'origin.git'));
    commit(app, 'First', files);
    git(app, 'push', '--quiet', '--set-upstream', 'origin', 'main');
    const store = new Store(join(folder, 'data'));
    store.set('paused', true);
    const governor = { state: () => ({}), look() {}, releaseRun() {}, running: new Map(), host: null };
    const runner = new Runner({
        repository: join(app, '.git'), data: join(folder, 'data'), config: { ...defaults, ...config }, instance: { id: 'app-1a2b3c', repo: 'app' }, store, governor, remote: null, github, reporter, secretsFile: null,
    });
    await runner.look();
    t.after(async () => {
        await runner.sending;
        store.runs.forEach((run) => clearTimeout(run.timer));
        store.close();
    });
    const push = (branch, message, more = {}) => {
        if (branch !== 'main') {
            git(app, 'switch', '--quiet', ...(git(app, 'branch', '--list', branch) ? [branch] : ['--create', branch]));
        }

        const sha = commit(app, message, more);
        git(app, 'push', '--quiet', 'origin', branch);

        return sha;
    };

    return { app, store, runner, governor, push };
}

const queued = (runner) => runner.queue.map(({ file, event, branch }) => [file.split('/').at(-1), event, branch]);

test('a pushed branch puts every workflow it starts in the queue, also those that only run here', async (t) => {
    const { runner, push } = await setUp(t);
    assert.deepEqual(queued(runner), []);
    push('feature/x', 'Change');
    await runner.look();

    assert.deepEqual(queued(runner), [['ci.yml', 'pull_request', 'feature/x'], ['only-here.yml', 'pull_request', 'feature/x']]);
});

test('a newer commit takes the place of the run before it, and the same one is not checked twice', async (t) => {
    const { runner, store, push } = await setUp(t);
    push('feature/x', 'One');
    await runner.look();
    push('feature/x', 'Two');
    await runner.look();
    await runner.look();

    assert.deepEqual(store.runs.map(({ title, status }) => [title, status]), [['Two', 'queued'], ['Two', 'queued'], ['One', 'completed'], ['One', 'completed']]);
});

test('what was checked before the push only has to be reported after it', async (t) => {
    const told = [];
    const reporter = { send: async (run, expected) => told.push([run.number, expected.length]) };
    const { app, runner, store, push } = await setUp(t, { reporter });
    git(app, 'switch', '--quiet', '--create', 'feature/x');
    commit(app, 'Here first');
    const runs = await runner.requestByHand({ branch: 'feature/x' });
    runs.forEach((run) => Object.assign(run, { status: 'completed', conclusion: 'success' }));
    await runner.sending;
    told.length = 0;
    git(app, 'push', '--quiet', 'origin', 'feature/x');
    await runner.look();
    await runner.sending;

    assert.equal(store.runs.length, 2);
    assert.deepEqual(told.map(([, expected]) => expected), [2, 2]);
    assert.equal(store.runs[0].report.state, 'sent');
    void push;
});

test('it can watch some branches, or nothing', async (t) => {
    const { runner, store, push } = await setUp(t, { config: { watch: ['feature/x'] } });
    push('feature/y', 'Not this');
    await runner.look();
    assert.equal(store.runs.length, 0);
    push('feature/x', 'This');
    await runner.look();
    assert.equal(store.runs.length, 2);
    store.set('watch', false);
    push('feature/x', 'No more');
    await runner.look();
    assert.equal(store.runs.length, 2);
});

test('for pull requests, it checks each new commit against its own base, and leaves forks alone', async (t) => {
    let pulls = [];
    const github = { openPulls: async () => pulls, web: '' };
    const { app, runner, store, push } = await setUp(t, { config: { watch: 'pulls' }, github });
    git(app, 'push', '--quiet', 'origin', 'main:release');
    await runner.look();
    const sha = push('feature/x', 'Change');
    pulls = [
        { number: 4, branch: 'feature/x', sha, base: 'release', isFork: false },
        { number: 5, branch: 'evil', sha, base: 'main', isFork: true },
    ];
    runner.pullsAsked = 0;
    await runner.look();

    assert.deepEqual(store.runs.map(({ pull, base }) => [pull, base]), [[4, 'release'], [4, 'release']]);
});

test('jobs can be chosen by hand, with what they need, and then do not speak for the whole', async (t) => {
    const { runner } = await setUp(t);
    const [run] = await runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml', jobs: ['b'] });

    assert.deepEqual(run.jobs.map(({ id }) => id), ['a', 'b']);
    assert.equal(run.partial, true);
    await assert.rejects(runner.requestByHand({ branch: 'nowhere' }), /no branch "nowhere"/);
    await assert.rejects(runner.requestByHand({ branch: 'main', file: 'x.yml' }), /has no x\.yml/);
    await assert.rejects(runner.requestByHand({ branch: 'main', file: '.github/workflows/ci.yml', jobs: ['zz'] }), /no such job/);
});

test('a workflow file that is broken is a failed run, and not silence', async (t) => {
    const { runner, push } = await setUp(t);
    push('feature/x', 'Break it', { '.github/workflows/bad.yml': 'jobs: [' });
    const runs = await runner.requestByHand({ branch: 'feature/x' });
    const bad = runs.find(({ file }) => file.endsWith('bad.yml'));

    assert.equal(bad.conclusion, 'failure');
    assert.match(bad.annotations[0].message, /cannot be read/);
});

test('re-running what failed takes along what waited for it', async (t) => {
    const { runner } = await setUp(t);
    const [run] = await runner.requestByHand({ branch: 'main' });
    Object.assign(run, { status: 'completed', conclusion: 'failure' });
    run.jobs[0].conclusion = 'failure';
    run.jobs[1].conclusion = 'skipped';
    const again = await runner.rerun(run, true);

    assert.deepEqual(again.only, ['a', 'b']);
    assert.equal(again.attemptOf, run.number);
    assert.equal(again.partial, false);
});

test('names of branches are safe to hand to git', () => {
    ['main', 'feature/x-1', 'fix#12', 'a+b', 'dependabot/npm/x@1.2'].forEach((name) => assert.ok(isBranch(name), name));
    ['', '-x', '--upload-pack=x', 'a..b', 'a b', 'a:b', 'a~1', 'a^', 'a\nb', '/a', 'a/', '../a', 'a@{1}', 7, null].forEach((name) => assert.ok(!isBranch(name), String(name)));
});

async function serve(t) {
    const all = await setUp(t);
    const app = createApp({ ...all, reporter: null, about: { repo: 'app' } });
    const server = createServer(app.handle);
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const { port } = server.address();
    const ask = (method, path, { body, headers = {} } = {}) =>
        new Promise((resolve, reject) => {
            request({ port, host: '127.0.0.1', method, path, headers: { Host: `localhost:${port}`, 'X-Local-Actions': '1', ...headers } }, async (response) => {
                let text = '';
                for await (const part of response) text += part;
                resolve({ status: response.statusCode, text, headers: response.headers });
            })
                .on('error', reject)
                .end(body && JSON.stringify(body));
        });

    return { ...all, ask };
}

test('only this computer may ask, and another website cannot start anything', async (t) => {
    const { ask, store } = await serve(t);

    assert.equal((await ask('GET', '/')).status, 200);
    assert.equal((await ask('GET', '/api/runs', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await ask('GET', '/api/runs', { headers: { Host: 'localhost.evil.example:4500' } })).status, 403);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main' }, headers: { 'X-Local-Actions': '' } })).status, 403);
    assert.equal(store.runs.length, 0);
    assert.match((await ask('GET', '/')).headers['content-security-policy'], /default-src 'self'/);
    assert.equal((await ask('GET', '/')).headers['access-control-allow-origin'], undefined);
});

test('no file outside the screen can be read', async (t) => {
    const { ask, runner } = await serve(t);
    const [{ number }] = await runner.requestByHand({ branch: 'main' });

    for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', `/api/runs/${number}/artifacts/..%2f..%2flocal-actions.sqlite`, `/api/runs/${number}/artifacts/%2e%2e/%2e%2e/local-actions.sqlite`]) {
        assert.equal((await ask('GET', path)).status, 404, path);
    }
});

test('runs are started, put first and taken out, and settings are checked', async (t) => {
    const { ask, runner } = await serve(t);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main' } })).status, 201);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: '--help' } })).status, 422);
    assert.equal((await ask('POST', '/api/runs', { body: { branch: 'main', file: '.github/workflows/nightly.yml' } })).status, 201);
    await ask('POST', '/api/runs/2/first');
    assert.deepEqual(runner.queue.map(({ number }) => number), [2, 1]);
    await ask('POST', '/api/runs/2/cancel');
    assert.deepEqual(runner.queue.map(({ number }) => number), [1]);

    assert.equal((await ask('POST', '/api/settings', { body: { jobs: 4, watch: ['main'] } })).status, 200);
    assert.equal(runner.budget.jobs, 4);

    for (const body of [{ jobs: 0 }, { jobs: '4' }, { cpuShare: 2 }, { watch: 'x' }, { other: 1 }, { jobs: 3, paused: 'yes' }]) {
        assert.equal((await ask('POST', '/api/settings', { body })).status, 422, JSON.stringify(body));
    }

    assert.equal(runner.budget.jobs, 4);
});
