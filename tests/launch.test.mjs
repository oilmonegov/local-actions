import assert from 'node:assert/strict';
import { chmodSync, cpSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { markOf } from '../lib/launch.mjs';
import { temporary, write } from './helpers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The program files of this checkout, in another folder. */
function install(folder) {
    for (const part of ['bin', 'lib', 'public', 'server.mjs', 'package.json']) {
        cpSync(join(root, part), join(folder, part), { recursive: true });
    }

    return folder;
}

test('the mark is of the program files alone, wherever they are', (t) => {
    const [one, two] = [install(temporary(t)), install(temporary(t))];
    const mark = markOf(one);
    assert.equal(markOf(two), mark);
    assert.equal(markOf(root), mark);

    write(two, { '.git/HEAD': 'x', 'tests/a.test.mjs': 'x', 'factory/a': 'x', 'node_modules/a/index.js': 'x', 'public/.DS_Store': 'x' });
    assert.equal(markOf(two), mark);

    for (const file of ['bin/watch-host.mjs', 'lib/app.mjs', 'public/ui/ui.css', 'server.mjs']) {
        const before = readFileSync(join(two, file), 'utf8');
        write(two, { [file]: `${before} ` });
        assert.notEqual(markOf(two), mark, file);
        write(two, { [file]: before });
    }
});

/** A "docker" that remembers the container it was told to run. */
const DOCKER = (state) => `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const state = ${JSON.stringify(state)};
if (args[0] === 'run') {
    const labels = Object.fromEntries(args.flatMap((arg, at) => (args[at - 1] === '--label' ? [arg.split('=')] : [])));
    writeFileSync(state, JSON.stringify([{ State: { Running: true }, HostConfig: {}, NetworkSettings: { Ports: { '4400/tcp': [{ HostPort: '4500' }] } }, Config: { Labels: labels } }]));
    appendFileSync(state + '.runs', process.env.LOCAL_ACTIONS + '\\n');
} else if (args[0] === 'rm') {
    rmSync(state);
} else if (args[0] === 'container') {
    if (!existsSync(state)) process.exit(1);
    console.log(readFileSync(state, 'utf8'));
}
`;

test('"up" passes the mark on, and starts again when only a file in bin/ differs', async (t) => {
    const folder = temporary(t);
    const copy = install(join(folder, 'copy'));
    symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'));
    // Nothing is left running: the watcher of the host does nothing here.
    write(copy, { 'bin/watch-host.mjs': '' });
    const state = join(folder, 'container.json');
    write(folder, { 'bin/docker': DOCKER(state), 'app/a.txt': 'a' });
    chmodSync(join(folder, 'bin/docker'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${join(folder, 'bin')}${delimiter}${path}`;
    const { up, watcherFile } = await import(pathToFileURL(join(copy, 'lib/launch.mjs')));
    const id = `test${process.pid}`;
    t.after(() => {
        process.env.PATH = path;
        rmSync(watcherFile(id), { force: true });
    });
    t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => [] }));

    const app = join(folder, 'app');
    const repository = { container: `local-actions-${id}`, id, root: app, repo: 'app', gitFolder: join(app, '.git') };
    const start = () => up(repository, { image: 'machine', machine: null, port: 4500 }, { say: () => {} });
    const runs = () => readFileSync(`${state}.runs`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

    assert.equal((await start()).isNew, true);
    assert.equal((await start()).isNew, false);
    assert.equal(runs()[0].mark, markOf(copy));
    assert.match(runs()[0].mark, /^[0-9a-f]{16}$/);

    write(copy, { 'bin/watch-host.mjs': '// changed\n' });
    assert.equal((await start()).isNew, true);
    assert.equal(runs().length, 2);
    assert.equal(runs()[1].mark, markOf(copy));
    assert.notEqual(runs()[1].mark, runs()[0].mark);
});
