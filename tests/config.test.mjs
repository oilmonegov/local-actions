import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkConfig, instanceOf, readConfig } from '../lib/config.mjs';
import { temporary, write } from './helpers.mjs';

test('two jobs go at once, unless the repository says otherwise', (t) => {
    assert.equal(readConfig(temporary(t)).jobs, 2);
    assert.equal(checkConfig({ jobs: 'auto' }).jobs, 'auto');
    assert.equal(checkConfig({ jobs: 4 }).jobs, 4);
});

test('a wrong or unknown setting is refused, with the file it is in', (t) => {
    const folder = temporary(t);
    write(folder, { '.local-actions/config.json': '{"jobz": 1}' });

    assert.throws(() => readConfig(folder), /config\.json: Unknown setting "jobz"/);
    assert.throws(() => checkConfig({ jobs: 0 }), /"jobs" must be/);
    assert.throws(() => checkConfig({ watch: [] }), /"watch" must be/);
    assert.doesNotThrow(() => checkConfig({ watch: ['pulls', 'main'] }));
    assert.throws(() => checkConfig({ caches: { a: '../up' } }), /"caches" must be/);
    assert.throws(() => checkConfig({ image: '--privileged' }), /"image" must be/);
});

test('two copies of one repository get names of their own', (t) => {
    const [one, other] = [temporary(t), temporary(t)];
    write(one, { 'My App/.git/HEAD': '' });
    write(other, { 'My App/.git/HEAD': '' });
    const first = instanceOf(`${one}/My App/.git`);
    const second = instanceOf(`${other}/My App/.git`);

    assert.equal(first.repo, 'My App');
    assert.match(first.container, /^local-actions-my-app-[0-9a-f]{6}$/);
    assert.notEqual(first.id, second.id);
});
