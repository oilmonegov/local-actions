import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitHub, parseRemote } from '../lib/github.mjs';
import { gateOf, headline, markdown, Reporter, statusOf } from '../lib/report.mjs';

const job = (name, conclusion, steps = []) => ({ id: name, name, conclusion, status: 'completed', startedAt: 0, completedAt: 65_000, steps });
const run = (more = {}) => ({
    number: 3, workflow: 'CI', file: '.github/workflows/ci.yml', event: 'pull_request', branch: 'x', base: 'main',
    headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), status: 'completed', conclusion: 'success', partial: false,
    startedAt: 0, completedAt: 65_000, annotations: [], jobs: [job('Tests', 'success')], ...more,
});
const failed = run({
    conclusion: 'failure',
    jobs: [job('Tests', 'failure', [{ key: '1', name: 'Pest | all', conclusion: 'failure' }]), job('Style', 'success')],
});

test('the address of a repository is read in every form, without its login', () => {
    const github = { host: 'github.com', api: 'https://api.github.com', web: 'https://github.com/o/r.x', repository: 'o/r.x' };

    for (const address of ['https://github.com/o/r.x.git', 'https://me:secret@github.com/o/r.x', 'git@github.com:o/r.x.git', 'ssh://git@github.com/o/r.x.git', 'ssh://git@ssh.github.com:443/o/r.x.git', 'git@work:o/r.x.git']) {
        assert.deepEqual(parseRemote(address), github, address);
    }

    assert.equal(parseRemote('https://git.firm.com/o/r').api, 'https://git.firm.com/api/v3');
    assert.equal(parseRemote('/a/folder'), null);
    assert.equal(parseRemote(''), null);
    assert.equal(parseRemote('git@github.com:o/r', 'p/q').repository, 'p/q');
});

test('one line says how a run ended', () => {
    assert.equal(headline(run()), '1 job passed in 1m 5s');
    assert.equal(headline(failed), '1 of 2 jobs failed: Tests');
    assert.equal(headline(run({ conclusion: 'skipped' })), 'Nothing to check: every job was skipped');
});

test('the report shows what failed with the end of its log, and nobody can break out of it', () => {
    const text = markdown(failed, () => ['\u001b[31mred\u001b[0m', '```', '</details> @everyone']);

    assert.match(text, /\| Tests \| ❌ failure \| 1m 5s \|/);
    assert.ok(!text.includes('\u001b'));
    assert.match(text, /````text\nred\n```\n<\/details> @everyone\n````/);
    assert.match(text, /GitHub did not run it again/);
    assert.ok(markdown({ ...failed, annotations: Array(200).fill({ level: 'error', message: '@team '.repeat(200) }) }, () => []).length < 60_000);
    assert.ok(!markdown({ ...failed, annotations: [{ level: 'error', message: 'hi @team' }] }, () => []).includes('@team'));
});

test('the gate opens only when the newest run of every workflow has passed', () => {
    const files = ['a.yml', 'b.yml'];
    const of = (file, conclusion, more = {}) => ({ ...run(), workflow: file, file, conclusion, status: conclusion ? 'completed' : 'in_progress', ...more });

    assert.equal(gateOf(files, [of('a.yml', 'success')]).state, 'pending');
    assert.equal(gateOf(files, [of('a.yml', 'success'), of('b.yml', null)]).state, 'pending');
    assert.equal(gateOf(files, [of('a.yml', 'success'), of('b.yml', 'failure')]).state, 'failure');
    assert.equal(gateOf(files, [of('b.yml', 'success'), of('a.yml', 'success'), of('b.yml', 'failure')]).state, 'success');
    assert.equal(gateOf(files, [of('b.yml', 'cancelled'), of('b.yml', 'success'), of('a.yml', 'success')]).state, 'failure');
    // Some hand-picked jobs do not speak for the workflow.
    assert.equal(gateOf(['a.yml'], [of('a.yml', 'success', { partial: true })]).state, 'pending');
});

function fake(answers = {}) {
    const calls = [];
    const github = new GitHub({
        api: 'https://api', web: 'https://github.com/o/r', repository: 'o/r', token: 'secret',
        fetch: async (url, { method, headers, body }) => {
            const path = url.replace('https://api/repos/o/r', '');
            calls.push({ method, path, body: body && JSON.parse(body), authorization: headers.Authorization });
            const answer = answers[`${method} ${path}`] ?? {};
            const { status = 200, data = answer } = answer.status ? answer : {};

            return new Response(JSON.stringify(data), { status });
        },
    });

    return { github, calls };
}

const pull = { number: 9, state: 'open', title: 't', head: { ref: 'x', sha: 'a'.repeat(40), repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } };
const store = (runs) => ({ runs, readLines: () => ({ lines: [{ text: 'the end' }] }) });

test('a finished run gives a status, the gate, and one comment that is changed in place', async () => {
    const { github, calls } = fake({
        [`GET /commits/${'a'.repeat(40)}/pulls`]: [pull],
        'GET /issues/9/comments?per_page=100&page=1': [{ id: 1, body: 'hi' }, { id: 5, body: '<!-- local-actions:.github/workflows/ci.yml -->\nold' }],
    });
    await new Reporter({ github, mode: 'comment', store: store([failed]), about: {} }).send(failed, [failed.file]);

    assert.deepEqual(calls.slice(0, 2).map(({ body }) => [body.context, body.state]), [['local-actions/CI', 'failure'], ['local-actions', 'failure']]);
    assert.deepEqual([calls.at(-1).method, calls.at(-1).path], ['PATCH', '/issues/comments/5']);
    assert.match(calls.at(-1).body.body, /the end/);
});

test('as a check, the report goes to the small workflow on GitHub', async () => {
    const { github, calls } = fake();
    await new Reporter({ github, mode: 'check', store: store([run()]), about: {} }).send(run(), [run().file]);
    const { path, body } = calls.at(-1);

    assert.equal(path, '/dispatches');
    assert.equal(body.client_payload.conclusion, 'success');
    // GitHub takes no more than ten things at the top.
    assert.ok(Object.keys(body.client_payload).length <= 10);
});

test('a running run only shows that it waits, and some jobs are never told as the whole', async () => {
    const { github, calls } = fake();
    const reporter = new Reporter({ github, mode: 'comment', store: store([]), about: {} });
    await reporter.send(run({ status: 'in_progress', conclusion: null }), []);

    assert.equal(calls[0].body.state, 'pending');
    assert.equal(calls.length, 2);
    await assert.rejects(reporter.send(run({ partial: true }), []), /Only some/);
});

test('what GitHub refuses is said in words, without the login', async () => {
    const { github } = fake({ [`POST /statuses/x`]: { status: 422, data: { message: 'No commit found for SHA: x' } } });

    await assert.rejects(github.setStatus('x', { description: '' }), (error) => /not on GitHub yet/.test(error.message) && !error.message.includes('secret'));
});

test('a login never goes to a site that is not GitHub', () => {
    assert.equal(parseRemote('git@gitlab.com:o/r.git'), null);
    assert.equal(parseRemote('https://bitbucket.org/o/r'), null);
    assert.equal(parseRemote('https://gitlab.com/o/r', 'o/mirror').api, 'https://api.github.com');
    assert.equal(parseRemote('git@github.com-work:o/r.git').host, 'github.com');
    assert.equal(parseRemote('https://firm.ghe.com/o/r').api, 'https://api.firm.ghe.com');
});

test('what was never looked at is not a pass, and GitHub keeps what only GitHub can run', () => {
    const mac = { ...job('mac', 'skipped'), unsupported: true };
    const unseen = run({ file: '.github/workflows/mac.yml', workflow: 'Mac', conclusion: 'skipped', jobs: [mac] });
    const own = { ...unseen, file: '.local-actions/workflows/mac.yml' };
    const byChoice = run({ conclusion: 'skipped', jobs: [job('Deploy', 'skipped')] });

    assert.equal(statusOf(unseen), 'error');
    assert.equal(statusOf(byChoice), 'success');
    assert.deepEqual(gateOf([run().file, unseen.file], [run(), unseen]), { state: 'success', description: 'The workflow passed, 1 left to GitHub (not Linux)' });
    assert.equal(gateOf([unseen.file], [unseen]).state, 'failure');
    assert.equal(gateOf([run().file, own.file], [run(), own]).state, 'failure');
});

test('an open pull request says when it last changed', async () => {
    const { github } = fake({ 'GET /pulls?state=open&per_page=100': [{ ...pull, updated_at: '2026-01-02T03:04:05Z' }] });

    assert.equal((await github.openPulls())[0].updated_at, '2026-01-02T03:04:05Z');
});
