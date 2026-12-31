import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { home, markOf, version } from '../lib/launch.mjs';
import { addNote, answerOf, exitOf, exits, guide, problemsOf, problemsText, shorten } from '../lib/answer.mjs';
import { commit, git, temporary, write } from './helpers.mjs';

const bin = fileURLToPath(new URL('../bin/local-actions.mjs', import.meta.url));
const step = (key, conclusion, more = {}) => ({ key, name: `Step ${key}`, command: 'npm test', status: 'completed', conclusion, lines: 3, ...more });
const job = (id, conclusion, more = {}) => ({ id, name: id, needs: [], status: conclusion ? 'completed' : 'in_progress', conclusion, startedAt: 1_000, completedAt: conclusion ? 5_000 : null, held: null, steps: [], ...more });
const run = (conclusion, jobs, more = {}) => ({
    number: 7, workflow: 'ci', file: '.github/workflows/ci.yml', branch: 'main', headSha: 'a'.repeat(40), pull: null, status: conclusion ? 'completed' : 'in_progress', conclusion, startedAt: 1_000, completedAt: conclusion ? 9_000 : null, jobs, annotations: [], ...more,
});

test('each ending has its own number, and what nobody looked at is no pass', () => {
    const passed = run('success', [job('a', 'success')]);
    const failed = run('failure', [job('a', 'failure')]);
    const going = run(null, [job('a', null)]);
    const unchecked = run('skipped', [job('mac', 'skipped', { unsupported: true })]);

    assert.equal(exitOf([passed]), exits.passed);
    assert.equal(exitOf([passed, run('skipped', [job('a', 'skipped')])]), exits.passed);
    assert.equal(exitOf([passed, going]), exits.running);
    assert.equal(exitOf([failed, going]), exits.failed);
    assert.equal(exitOf([run('cancelled', [job('a', 'cancelled')])]), exits.failed);
    assert.equal(exitOf([passed, unchecked]), exits.error);
    assert.equal(answerOf(unchecked, '').state, 'unchecked');
    assert.equal(new Set(Object.values(exits)).size, 5);
});

test('only a cancelled run says why, and its exit code is the same', () => {
    const reason = 'cancelled by user';
    const stopped = run('cancelled', [job('a', 'cancelled')], { reason });

    assert.deepEqual([answerOf(stopped, '').state, answerOf(stopped, '').reason], ['cancelled', reason]);
    assert.equal(exitOf([stopped]), exits.failed);
    assert.ok(!('reason' in answerOf(run('cancelled', []), '')));

    for (const conclusion of ['success', 'failure', 'skipped', null]) {
        assert.ok(!('reason' in answerOf(run(conclusion, [], { reason }), '')), String(conclusion));
    }
});

test('"show" ends its first line with why a run was cancelled', async (t) => {
    const cancelled = (number, more) => run('cancelled', [job('a', 'cancelled')], { number, ...more });
    const { call } = await serve(t, { 'GET runs/220': cancelled(220, { reason: 'superseded by run 221' }), 'GET runs/219': cancelled(219) });
    const first = async (number) => (await call('show', number)).out.split('\n')[0];

    assert.match(await first('220'), / Run 220, ci on main@aaaaaaa: cancelled, superseded by run 221$/);
    assert.match(await first('219'), / Run 219, ci on main@aaaaaaa: cancelled$/);
});

test('the pages that name the JSON fields name the reasons too', () => {
    for (const page of ['agents.md', 'commands.md']) {
        const text = readFileSync(new URL(`../docs/${page}`, import.meta.url), 'utf8');

        for (const word of ['`reason`', 'superseded by run N', 'cancelled by user', 'stopped by a restart of Local Actions']) {
            assert.ok(text.includes(word), `${page}: ${word}`);
        }
    }
});

test('a problem is told with its command, its cause and the end of its log', async () => {
    const one = run('failure', [job('tests', 'failure', { steps: [step('1', 'success'), step('2', 'failure')] }), job('lint', 'success')]);
    const lines = ['\u001b[31mgetaddrinfo EAI_AGAIN registry.npmjs.org\u001b[0m', 'npm error failed to fetch'].map((text) => ({ text }));
    const [problem, ...others] = await problemsOf(one, async (...asked) => {
        assert.deepEqual(asked.slice(0, 2), ['tests', '2']);

        return lines;
    });

    assert.equal(others.length, 0);
    assert.deepEqual([problem.job, problem.step, problem.command], ['tests', '2', 'npm test']);
    assert.match(problem.cause, /internet/);
    assert.equal(problem.log[0], 'getaddrinfo EAI_AGAIN registry.npmjs.org');
    assert.match(problemsText(7, [problem]), /local-actions log 7 --job tests --step 2/);
});

test('what went wrong around the steps is told too', async () => {
    const one = run('failure', [], { annotations: [{ level: 'error', message: 'ci.yml cannot be read: it is empty' }, { level: 'warning', message: 'old' }] });

    assert.deepEqual(await problemsOf(one, async () => []), [{ summary: 'ci.yml cannot be read: it is empty' }]);
});

test('answers are short, also when a log is one endless line', () => {
    assert.deepEqual(shorten(['a', 'b', 'c'], 4), ['b', 'c']);
    assert.deepEqual(shorten(['a', 'x'.repeat(50) + 'end'], 5), ['xxend']);
    assert.deepEqual(shorten([]), []);
    const answer = answerOf(run('success', [job('a', 'success')]), 'http://127.0.0.1:4500');
    assert.equal(answer.url, 'http://localhost:4500/#/runs/7');
    assert.equal(answer.seconds, 8);
    assert.ok(!('problems' in answer) && !('pull' in answer) && !('waits' in answer.jobs[0]));
});

test('the note goes where agents look, once, and leaves the rest as it is', (t) => {
    const folder = temporary(t);
    const read = (name) => readFileSync(join(folder, name), 'utf8');
    write(folder, { 'AGENTS.md': '# Ours\n\nBe kind.\n', 'CLAUDE.md': 'See @AGENTS.md\n', 'GEMINI.md': '# Gemini\n' });

    assert.deepEqual(addNote(folder), ['AGENTS.md', 'GEMINI.md']);
    assert.ok(read('AGENTS.md').startsWith('# Ours\n\nBe kind.\n\n<!-- local-actions -->'));
    assert.equal(read('CLAUDE.md'), 'See @AGENTS.md\n');
    assert.deepEqual(addNote(folder), []);

    write(folder, { 'AGENTS.md': read('AGENTS.md').replace('Commit your work', 'Old words') + '\nAfter.\n' });
    assert.deepEqual(addNote(folder), ['AGENTS.md']);
    assert.match(read('AGENTS.md'), /Commit your work[^]*<!-- \/local-actions -->\n\nAfter\.\n$/);
    assert.equal(read('AGENTS.md').split('<!-- local-actions -->').length, 2);
});

test('the guide names every exit code, and only commands that are there', () => {
    const help = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' }).stdout;
    const known = new Set([...help.matchAll(/^ {2}([a-z]+)/gm)].map(([, name]) => name).concat('resume', 'help'));
    const root = new URL('..', import.meta.url);
    const pages = ['README.md', 'CONTRIBUTING.md', ...readdirSync(new URL('docs', root)).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)];
    const files = pages.map((page) => readFileSync(new URL(page, root), 'utf8'));

    for (const code of Object.values(exits)) {
        assert.match(guide(), new RegExp(`^\\| ${code} `, 'm'));
    }

    for (const [, name] of files.join('\n').matchAll(/(?:`|^)local-actions ([a-z]+)/gm)) {
        assert.ok(known.has(name), name);
    }

    for (const [, option] of files.join('\n').matchAll(/`[^`\n]*?local-actions [^`\n]*?--([a-z]+)/g)) {
        assert.ok(help.includes(`--${option}`), option);
    }
});

test('every link in the documentation leads somewhere', () => {
    const root = new URL('..', import.meta.url);
    const read = (page) => readFileSync(new URL(page, root), 'utf8');
    const anchors = (text) => [...text.matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-'));

    for (const page of ['README.md', 'CONTRIBUTING.md', 'AGENTS.md', ...readdirSync(new URL('docs', root)).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)]) {
        for (const [, link] of read(page).matchAll(/(?:\]\(|href="|src(?:set)?=")(?!https?:)([^)"]+)/g)) {
            const [path, anchor] = link.split('#');
            const target = path ? new URL(path, new URL(page, root)) : new URL(page, root);
            assert.ok(existsSync(target), `${page}: ${link}`);
            assert.ok(!anchor || anchors(readFileSync(target, 'utf8')).includes(anchor), `${page}: ${link}`);
        }
    }
});

/** The real command, with a runner that is made up and a "docker" that says it is on. */
async function serve(t, answers) {
    const folder = temporary(t);
    const asked = [];
    const server = createServer(async (request, response) => {
        const chunks = await request.toArray();
        const path = request.url.replace('/api/', '');
        asked.push([request.method, path, chunks.length ? JSON.parse(Buffer.concat(chunks)) : null]);
        const answer = answers[`${request.method} ${path.split('?')[0]}`];
        if (answer === 'silent') {
            return;
        }

        response.writeHead(answer && !answer.refused ? 200 : 422, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer ?? { message: `No ${path}` }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const app = join(folder, 'app');
    write(folder, { 'app/a.txt': 'a' });
    git(app, 'init', '--quiet', '--initial-branch=main');
    commit(app, 'First');
    write(folder, { 'bin/docker': DOCKER(server.address().port) });
    chmodSync(join(folder, 'bin/docker'), 0o755);
    const callFrom = (cwd, path = `${join(folder, 'bin')}${delimiter}${process.env.PATH}`) => (...args) =>
        new Promise((resolve) => {
            const child = spawn(process.execPath, [bin, ...args], { cwd, env: { ...process.env, PATH: path } });
            let [out, err] = ['', ''];
            child.stdout.on('data', (text) => (out += text));
            child.stderr.on('data', (text) => (err += text));
            child.on('close', (code) => resolve({ code, out, err }));
        });

    return { call: callFrom(app), callFrom, asked, app, folder };
}

const DOCKER = (port) => `#!/usr/bin/env node
const name = process.argv.at(-1);
console.log(JSON.stringify([{ State: { Running: true }, HostConfig: {}, NetworkSettings: { Ports: { '4400/tcp': [{ HostPort: '${port}' }] } }, Config: { Labels: { 'local-actions.instance': name.replace('local-actions-', '') } } }]));
`;

test('a check answers with its exit code, and with data alone on standard output', async (t) => {
    const failed = run('failure', [job('tests', 'failure', { steps: [step('2', 'failure')] })]);
    const { call, asked, app } = await serve(t, {
        'POST runs': [run(null, [])],
        'GET runs/7': failed,
        'GET runs/7/log': { lines: [{ text: 'expected 1 to be 2' }, { text: 'other' }] },
    });
    write(app, { 'b.txt': 'not committed' });

    const data = await call('check', '--json');
    assert.equal(data.code, 1, data.err);
    const answer = JSON.parse(data.out);
    assert.deepEqual([answer.passed, answer.finished, answer.uncommitted], [false, true, 1]);
    assert.deepEqual(answer.runs[0].problems[0].log, ['expected 1 to be 2', 'other']);
    assert.match(data.err, /Not checked: 1 changed file/);
    assert.deepEqual(asked[0], ['POST', 'runs', { branch: 'main' }]);

    const words = await call('check');
    assert.equal(words.code, 1);
    assert.match(words.out, /It ran: npm test[^]*expected 1 to be 2/);

    const found = await call('log', '7', '--find', 'EXPECTED');
    assert.match(found.out, /expected 1 to be 2\n$/);
    assert.doesNotMatch(found.out, /other/);
});

test('a check that takes too long says how to go on, and a wrong command is no failed check', async (t) => {
    const going = run(null, [job('tests', null)]);
    const { call, asked } = await serve(t, {
        'POST runs': [going],
        'GET runs/7': going,
        'GET choices': { workflows: [{ file: 'ci.yml', name: 'ci', jobs: [{ id: 'tests', name: 'Tests' }] }] },
    });
    const [late, wrong, none, job404, nothing] = await Promise.all([
        call('check', '--timeout', '1'), call('wait', 'x'), call('cancel'), call('check', '--job', 'nope', '--json'), call('show', '9'),
    ]);

    assert.equal(late.code, 3, late.err);
    assert.match(late.err, /local-actions wait 7/);
    assert.deepEqual([wrong.code, none.code, job404.code, nothing.code], [2, 2, 4, 4]);
    assert.match(JSON.parse(job404.out).error, /No workflow has the job "nope"/);

    asked.length = 0;
    await call('run', '--job', 'Tests');
    assert.deepEqual(asked.find(([method]) => method === 'POST')[2], { branch: 'main', file: 'ci.yml', jobs: ['Tests'] });
});

test('an answer has the addresses of a run only where they are known', async (t) => {
    const commitUrl = `https://github.com/acme/app/commit/${'a'.repeat(40)}`;
    const pullUrl = 'https://github.com/acme/app/pull/3';
    const passed = (number, more) => run('success', [job('a', 'success')], { number, ...more });
    const all = [passed(3, { pull: 3, pullUrl, commitUrl }), passed(2, { commitUrl }), passed(1, {})];
    const { call } = await serve(t, { 'GET runs': all, 'GET runs/3': all[0], 'GET runs/2': all[1], 'GET runs/1': all[2] });
    const status = JSON.parse((await call('status', '--json')).out).runs;
    assert.deepEqual(status.map((one) => [one.pullUrl, one.commitUrl]), [[pullUrl, commitUrl], [undefined, commitUrl], [undefined, undefined]]);
    assert.deepEqual(status.map((one) => ['pullUrl' in one, 'commitUrl' in one]), [[true, true], [false, true], [false, false]]);

    const shown = await Promise.all([3, 2, 1].map((number) => call('show', String(number), '--json')));
    assert.deepEqual(shown.map(({ out }) => Object.keys(JSON.parse(out)).filter((key) => /Url$/.test(key))), [['pullUrl', 'commitUrl'], ['commitUrl'], []]);
    assert.equal(JSON.parse(shown[0].out).pullUrl, pullUrl);

    assert.ok((await call('show', '3')).out.includes(`\n  ${pullUrl}\n  ${commitUrl}\n`));
    const bare = (await call('show', '1')).out;
    assert.doesNotMatch(bare, /github|null|undefined/);
});

test('the pages that name the JSON fields name the addresses too', () => {
    for (const page of ['agents.md', 'commands.md']) {
        assert.match(readFileSync(new URL(`../docs/${page}`, import.meta.url), 'utf8'), /`pullUrl`[^]*`commitUrl`/);
    }
});

test('status ends the line of a queued run with its place, also with runs that are not listed', async (t) => {
    const waits = (number, place) => ({ ...run(null, [], { number, place }), status: 'queued' });
    // 16 queued, newest first as the runner sends them. Run 3 was put first; 1 is not among the 15 listed.
    const all = [run('success', [], { number: 20 }), ...Array.from({ length: 16 }, (_, at) => waits(16 - at, 16 - at === 3 ? 0 : 16 - at))];
    const { call } = await serve(t, { 'GET runs': all });
    const lines = (await call('status')).out.trimEnd().split('\n');
    const of = (number) => lines.find((line) => line.includes(` ${number}  ci`));

    assert.equal(lines.length, 15);
    assert.match(of(20), /main@aaaaaaa$/);
    assert.match(of(3), /queued \(1st\)$/);
    assert.match(of(4), /queued \(4th\)$/);
    assert.match(of(11), /queued \(11th\)$/);
    assert.match(of(12), /queued \(12th\)$/);
    assert.match(of(13), /queued \(13th\)$/);
    assert.match(of(16), /queued \(16th\)$/);
    assert.ok(!('place' in JSON.parse((await call('status', '--json')).out).runs[1]));
});

test('"--if-missing" says when nothing was queued, and names only what is new', async (t) => {
    const found = run('failure', [], { already: true });
    const answers = { 'POST runs': [found] };
    const { call, asked } = await serve(t, answers);

    const nothing = await call('run', '--if-missing');
    assert.deepEqual([nothing.code, nothing.out], [0, 'already queued, running or done for aaaaaaa\n'], nothing.err);
    assert.deepEqual(asked[0], ['POST', 'runs', { branch: 'main', ifMissing: true }]);

    answers['POST runs'] = [found, run(null, [], { number: 8 })];
    const some = await call('run', '--if-missing');
    assert.equal(some.code, 0, some.err);
    assert.match(some.out, /^Run 8 \(ci\): http:\/\/localhost:\d+\/#\/runs\/8\n$/);

    const data = await call('run', '--if-missing', '--json');
    assert.equal(data.code, 0, data.err);
    assert.deepEqual(JSON.parse(data.out).runs.map(({ run: number, already }) => [number, already]), [[7, true], [8, undefined]]);

    asked.length = 0;
    for (const [args, why] of [[['run', '--job', 'a'], /--job/], [['run', '--wait'], /--wait/], [['check'], /only for "run"/], [['status'], /only for "run"/], [[], /only for "run"/]]) {
        const refused = await call(...args, '--if-missing');
        assert.equal(refused.code, 2, args.join(' '));
        assert.match(refused.err, why);
    }

    assert.deepEqual(asked, []);
});

test('"--repo" does the same from anywhere as the command does inside that folder', async (t) => {
    const passed = run('success', [job('a', 'success')]);
    const { callFrom, asked, app, folder } = await serve(t, { 'POST runs': [run(null, [])], 'GET runs': [passed], 'GET runs/7': passed });
    const worktree = join(folder, 'tree');
    git(app, 'worktree', 'add', '--quiet', '-b', 'feature/tree', worktree);
    write(worktree, { 'new.txt': 'not committed', 'deep/more.txt': 'not committed' });
    const other = join(folder, 'other');
    write(folder, { 'other/a.txt': 'a', 'plain/a.txt': 'a' });
    git(other, 'init', '--quiet', '--initial-branch=elsewhere');
    commit(other, 'Other');
    write(other, { 'x.txt': 'x', 'y.txt': 'y', 'z.txt': 'z' });
    const outside = callFrom(join(folder, 'plain'));

    for (const [from, path, branch, left] of [
        [outside, app, 'main', 0],
        [outside, '../tree', 'feature/tree', 2],
        [outside, join(worktree, 'deep'), 'feature/tree', 2],
        [callFrom(other), app, 'main', 0],
    ]) {
        asked.length = 0;
        const checked = await from('check', '--repo', path, '--json');
        assert.equal(checked.code, 0, checked.err);
        assert.equal(JSON.parse(checked.out).uncommitted, left);
        assert.deepEqual(asked[0], ['POST', 'runs', { branch }]);
        assert.equal((await from('run', '--repo', path)).code, 0);
        assert.equal((await from('status', '--repo', path)).code, 0);
    }

    asked.length = 0;

    for (const path of ['', 'nowhere', join(folder, 'plain'), join(app, 'a.txt')]) {
        const refused = await callFrom(other)('run', '--repo', path, '--json');
        assert.equal(refused.code, 4, refused.err);
        assert.ok(JSON.parse(refused.out).error.includes(`"${path}"`), refused.out);
    }

    assert.deepEqual(asked, []);
    assert.match((await outside('status')).err, /^This is not a git repository\. Go into one first\.$/m);
});

test('"--pull" looks for the workflow in the pull request, and passes on why it is not there', async (t) => {
    const why = '"feature/x" has no .github/workflows/ci.yml. Merge "main" into it.';
    const answers = {
        'GET choices': { workflows: [{ file: '.github/workflows/new.yml', name: 'new', jobs: [{ id: 'tests', name: 'Tests' }] }] },
        'POST runs': [run(null, [])],
    };
    const { call, asked } = await serve(t, answers);

    for (const args of [['--workflow', 'new'], ['--job', 'tests']]) {
        asked.length = 0;
        const queued = await call('run', '--pull', '12', ...args);
        assert.equal(queued.code, 0, queued.err);
        assert.deepEqual(asked.map(([, path, body]) => [path, body]), [
            ['choices?pull=12', null],
            ['runs', { pull: 12, file: '.github/workflows/new.yml', ...(args[0] === '--job' && { jobs: ['tests'] }) }],
        ]);
    }

    answers['POST runs'] = { refused: true, message: why };
    const missing = await call('run', '--pull', '12', '--workflow', 'ci', '--json');
    assert.deepEqual([missing.code, JSON.parse(missing.out).error], [4, why]);
    assert.deepEqual(asked.at(-1), ['POST', 'runs', { pull: 12, file: 'ci' }]);
});

const own = `${version}\n`;
const second = (running) => `${own}Running for this repository: ${running}\n`;

test('"--version" names what runs for this repository, and warns when that is other code', async (t) => {
    const answers = { 'GET machine': { version, mark: markOf(home) } };
    const { call, callFrom, app, folder } = await serve(t, answers);

    for (const flag of ['--version', '-v']) {
        assert.deepEqual(await call(flag), { code: 0, out: second(version), err: '' });
    }

    write(folder, { 'plain/a.txt': 'a' });
    const outside = callFrom(join(folder, 'plain'));
    assert.deepEqual(await outside('--version', '--repo', app), { code: 0, out: second(version), err: '' });
    const wrong = await outside('--version', '--repo', 'nowhere');
    assert.deepEqual([wrong.code, wrong.out], [4, '']);

    for (const [running, why] of [
        [{ version: '9.9.9', mark: markOf(home) }, new RegExp(`version 9\\.9\\.9, and this command is version ${version.replaceAll('.', '\\.')}`)],
        [{ version, mark: 'other' }, /number is the same, and the code is not/],
        [{ version }, /older install/],
    ]) {
        answers['GET machine'] = running;
        const told = await call('--version');
        assert.deepEqual([told.code, told.out], [0, second(running.version)]);
        assert.match(told.err, why);
        assert.match(told.err, /run "local-actions up"/);
    }
});

test('"--version" never fails or hangs because of the runner', async (t) => {
    const answers = {};
    const { call, callFrom, asked, app, folder } = await serve(t, answers);
    const plain = { code: 0, out: own, err: '' };

    for (const answer of [undefined, 'silent']) {
        answers['GET machine'] = answer;
        const told = await call('--version');
        assert.deepEqual([told.code, told.out], [0, own]);
        assert.match(told.err, /could not be read/);
    }

    asked.length = 0;
    write(folder, { 'plain/a.txt': 'a' });
    assert.deepEqual(await callFrom(join(folder, 'plain'))('--version'), plain);

    // Only git is on this PATH, so there is no Docker.
    mkdirSync(join(folder, 'bare'));
    symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(folder, 'bare/git'));
    assert.deepEqual(await callFrom(app, join(folder, 'bare'))('--version'), plain);

    for (const docker of [
        '#!/bin/sh\nexit 1\n',
        `#!/bin/sh\necho '[{"State":{"Running":true},"HostConfig":{},"NetworkSettings":{},"Config":{"Labels":{}}}]'\n`,
    ]) {
        write(folder, { 'bin/docker': docker });
        assert.deepEqual(await call('--version'), plain);
    }

    assert.deepEqual(asked, []);
});
