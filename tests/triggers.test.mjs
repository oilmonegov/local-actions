import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventByHand, eventFor, eventForPush, followsRun, matchesPattern, pushesBetween, readPushed } from '../lib/triggers.mjs';

const on = (events) => ({ on: events });
const push = (more) => ({ branch: 'feature/x', defaultBranch: 'main', files: ['src/a.js'], ...more });

test('a branch that moved or is new was pushed, and a deleted one was not', () => {
    const before = readPushed('a1 refs/remotes/origin/HEAD\na1 refs/remotes/origin/main\nb1 refs/remotes/origin/old');
    const now = readPushed('a2 refs/remotes/origin/main\nc1 refs/remotes/origin/feature/y');

    assert.deepEqual(pushesBetween(before, now), [
        { branch: 'main', sha: 'a2', before: 'a1' },
        { branch: 'feature/y', sha: 'c1', before: undefined },
    ]);
});

test('patterns follow the rules of GitHub', () => {
    for (const [pattern, text, is] of [
        ['feature/*', 'feature/a', true],
        ['feature/*', 'feature/a/b', false],
        ['feature/**', 'feature/a/b', true],
        ['**/README.md', 'README.md', true],
        ['**/README.md', 'docs/README.md', true],
        ['*.js', 'src/a.js', false],
        ['**.js', 'src/a.js', true],
        ['v[12].x', 'v2.x', true],
        ['a.b', 'axb', false],
        ['main', 'main2', false],
    ]) {
        assert.equal(matchesPattern(pattern, text), is, `${pattern} on ${text}`);
    }
});

test('a branch is checked once as a pull request, and the default branch as a push', () => {
    const both = on({ push: {}, pull_request: {} });

    assert.equal(eventForPush(both, push()), 'pull_request');
    assert.equal(eventForPush(both, push({ branch: 'main' })), 'push');
    assert.equal(eventForPush(on({ push: {} }), push()), 'push');
    assert.equal(eventForPush(on({ schedule: {} }), push()), null);
});

test('branches and paths decide what starts', () => {
    assert.equal(eventForPush(on({ push: { branches: ['main'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { branches: ['**', '!feature/**'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { 'branches-ignore': ['feature/**'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { tags: ['v*'] } }), push()), null);
    assert.equal(eventForPush(on({ pull_request: { branches: ['release'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { paths: ['docs/**'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { paths: ['src/**'] } }), push()), 'push');
    assert.equal(eventForPush(on({ push: { 'paths-ignore': ['src/**'] } }), push()), null);
    assert.equal(eventForPush(on({ push: { 'paths-ignore': ['src/**'] } }), push({ files: null })), 'push');
    assert.equal(eventForPush(on({ pull_request: { types: ['labeled'] } }), push()), null);
});

test('by hand, a workflow gets the event it was made for', () => {
    assert.equal(eventByHand(on({ push: {}, pull_request: {} }), false), 'pull_request');
    assert.equal(eventByHand(on({ push: {}, pull_request: {} }), true), 'push');
    assert.equal(eventByHand(on({ schedule: {} }), true), 'schedule');
});

test('a workflow can follow another', () => {
    const deploy = on({ workflow_run: { workflows: ['ci'], types: ['completed'], branches: ['main'] } });

    assert.ok(followsRun(deploy, { workflow: 'ci', branch: 'main' }));
    assert.ok(!followsRun(deploy, { workflow: 'ci', branch: 'x' }));
    assert.ok(!followsRun(deploy, { workflow: 'lint', branch: 'main' }));
});

test('the event says what GitHub would say, with the branch the pull request goes to', () => {
    const run = { number: 7, title: 'Hi', branch: 'x', headSha: 'head', baseSha: 'base', after: { workflow: 'ci', conclusion: 'success' } };
    const pull = eventFor({ ...run, event: 'pull_request' }, 'develop');

    assert.deepEqual(pull.pull_request.base, { ref: 'develop', sha: 'base' });
    assert.equal(eventFor({ ...run, event: 'push' }, 'main').before, 'base');
    assert.equal(eventFor({ ...run, event: 'workflow_run' }, 'main').workflow_run.name, 'ci');
});

test('a pull request knows its own number, and that it is not from a fork', () => {
    const event = eventFor({ number: 57, pull: 12, event: 'pull_request', branch: 'x', base: 'develop', title: 't', headSha: 'h', baseSha: 'b' }, 'main', 'o/r');

    assert.equal(event.number, 12);
    assert.equal(event.pull_request.number, 12);
    assert.equal(event.pull_request.base.ref, 'develop');
    assert.equal(event.repository.default_branch, 'main');
    assert.equal(event.pull_request.head.repo.full_name, event.repository.full_name);
});
