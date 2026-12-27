import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differ, readBlocks, resultOf, wordsOf } from '../public/blocks.js';

const read = (...texts) => readBlocks(texts.flat().map((text) => ({ time: 0, text }))).blocks;
const kinds = (blocks) => blocks.map(({ kind }) => kind);

test('no line is ever left out, whatever it is read as', () => {
    const texts = [
        '⭐ Run Set up job', '🚀  Start image=x/y:1', "  ☁  git clone 'https://github.com/actions/checkout' # ref=v7", '',
        '::group::Versions', 'node: v24.1.0', 'npm: 11.2.0', '::endgroup::', '[command]/usr/bin/tar xz', 'added 3 packages, and audited 4 packages in 1s',
        '✔ one (1.5ms)', '', '✖ two (2ms)', 'plain', '::error file=a.js,line=3::Broken', '  3| x()', '   | ^', 'ℹ pass 1', 'ℹ fail 1', '::debug::hm',
    ];
    const blocks = read(texts);

    assert.deepEqual(blocks.flatMap(({ lines }) => lines.map(({ text }) => text)), texts);
});

test('a log that arrives line by line is read as one that is there at once', () => {
    const texts = ['✔ a (1ms)', '✔ b (1ms)', '', 'ℹ tests 2', 'ℹ pass 2', 'done'];
    const slow = readBlocks();
    texts.forEach((text) => slow.push({ time: 0, text }));

    assert.deepEqual(slow.blocks, read(texts));
});

test('tests are read from what each runner writes', () => {
    const [{ kind, items }] = read(
        '✔ adds (12.5ms)', '\u001b[32m✓\u001b[39m src/a.test.ts \u001b[2m(14 tests)\u001b[22m', '❯ src/b.test.ts (11 tests | 1 failed)',
        '--- FAIL: TestPrice (0.02s)', 'tests/test_a.py::test_one PASSED [ 10%]', 'not ok 3 - divides', 'ok 4 - later # SKIP not now',
    );

    assert.equal(kind, 'tests');
    assert.deepEqual(items.map(({ state }) => state), ['success', 'success', 'failure', 'failure', 'success', 'failure', 'skipped']);
    assert.deepEqual([items[0].name, items[0].took, items[1].name, items[3].took], ['adds', 12.5, 'src/a.test.ts (14 tests)', 20]);
});

test('a title or an arrow that points is not a test', () => {
    assert.deepEqual(kinds(read('✖ failing tests:', '❯ src/price.test.ts:19:22')), ['text']);
});

test('results of known runners give the same numbers', () => {
    const numbers = (...texts) => {
        const blocks = read(texts);
        assert.deepEqual(kinds(blocks), ['result']);

        return resultOf(blocks[0]);
    };

    assert.deepEqual(numbers('ℹ tests 5', 'ℹ pass 4', 'ℹ fail 1', 'ℹ skipped 0', 'ℹ todo 0', 'ℹ cancelled 0', 'ℹ duration_ms 40.5').took, 40.5);
    assert.deepEqual(numbers(' Test Files  1 failed | 41 passed (42)', '      Tests  1 failed | 388 passed (389)', '   Duration  3.20s'), {
        tests: { failed: 1, passed: 388 }, files: { failed: 1, passed: 41 }, took: 3200,
    });
    assert.deepEqual(numbers('  Tests:    1 failed, 41 passed (90 assertions)').tests, { failed: 1, passed: 41 });
    assert.deepEqual(numbers('Tests: 10, Assertions: 20, Failures: 1, Skipped: 2.').tests, { failed: 1, skipped: 2, passed: 7 });
    assert.deepEqual(numbers('OK (10 tests, 20 assertions)').tests, { failed: 0, skipped: 0, passed: 10 });
    assert.deepEqual(numbers('===== 1 failed, 2 passed in 0.50s ====='), { tests: { failed: 1, passed: 2 }, files: null, took: 500 });
});

test('a cancelled test is not lost behind a zero', () => {
    const [block] = read('ℹ pass 3', 'ℹ fail 1', 'ℹ cancelled 0');

    assert.equal(resultOf(block).tests.failed, 1);
});

test('what was expected is set against what there was', () => {
    assert.deepEqual(read('AssertionError: expected "a" to be "b"')[0].items, [{ was: '"a"', wanted: '"b"' }]);
    assert.deepEqual(read('Failed asserting that 2 is identical to 3.')[0].items, [{ was: '2', wanted: '3' }]);
    assert.equal(read('Expected: 1', 'Received: 2', 'Expected: 3', 'Received: 4').length, 2);
    assert.deepEqual(differ('"€12.50"', '"€12,50"'), [['"€12', '.', '50"'], ['"€12', ',', '50"']]);
    assert.deepEqual(differ('aa', 'a'), [['a', 'a', ''], ['a', '', '']]);
});

test('code keeps its numbers, and a message its place', () => {
    const [code, message] = read('  18| a()', '  19| b()', '    | ^', '::error file=src/a.ts,line=19::Broken');

    assert.deepEqual(code.items, [{ number: 18, code: ' a()', isMarked: false }, { number: 19, code: ' b()', isMarked: false }, { arrow: true }]);
    assert.deepEqual(message.items, [{ level: 'error', text: 'Broken', place: 'src/a.ts:19' }]);
});

test('setting up is told in steps, and packages in numbers', () => {
    const [setup] = read("  🐳  docker pull image=x/y:1 platform=", "  ☁  git clone 'https://github.com/actions/setup-node' # ref=v7");

    assert.deepEqual(setup.items, [{ step: 'image', what: 'x/y:1' }, { step: 'action', what: 'actions/setup-node v7' }]);
    assert.deepEqual(read('added 1,204 packages, and audited 1,205 packages in 3s', '', '2 vulnerabilities (1 low, 1 high)')[0].items, [
        { added: 1204, looked: 1205, took: 3000 }, { weak: 2, level: '1 low, 1 high' },
    ]);
});

test('silence is said, but not inside a group', () => {
    const at = (seconds, text) => ({ time: seconds * 1000, text });

    assert.deepEqual(kinds(readBlocks([at(0, 'a'), at(2, 'b'), at(9, 'c')]).blocks), ['text', 'quiet', 'text']);
    assert.deepEqual(kinds(readBlocks([at(0, '::group::x'), at(9, 'b'), at(9, '::endgroup::')]).blocks), ['group']);
});

test('words worth finding are marked, and good news is not', () => {
    const marked = (text) => wordsOf(text).filter(({ kind }) => kind !== 'plain').map(({ kind, text: part }) => [kind, part]);

    assert.deepEqual(marked('Error in src/a.ts:3:1, see https://x.y/z'), [['bad', 'Error'], ['file', 'src/a.ts:3:1'], ['link', 'https://x.y/z']]);
    assert.deepEqual(marked('0 errors, no failure'), []);
    assert.equal(wordsOf('0 failed, 1 failed').map(({ text }) => text).join(''), '0 failed, 1 failed');
});

test('a trace tells your own files from those of Node and packages', () => {
    const [{ kind, items }] = read('    at add (file:///data/work/2/shop/src/a.mjs:94:12)', '    at Test.run (node:internal/test:14:2)', '    at /app/node_modules/x/y.js:1:2');

    assert.equal(kind, 'trace');
    assert.deepEqual(items.map(({ place, isOwn }) => [place, isOwn]), [['src/a.mjs:94:12', true], ['node:internal/test:14:2', false], ['/app/node_modules/x/y.js:1:2', false]]);
});

test('plain values that differ are a comparison, and code is not', () => {
    assert.deepEqual(read('  0 !== 0.25')[0].items, [{ was: '0', wanted: '0.25' }]);
    assert.deepEqual(kinds(read('if (a !== b) {', 'a !== b')), ['text']);
});
