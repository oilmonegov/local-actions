import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readColours, readLine } from '../public/log.js';

test('terminal colours become classes', () => {
    assert.deepEqual(
        readColours('\u001b[32;1m✓\u001b[39;22m it \u001b[90mworks\u001b[0m'),
        [
            { text: '✓', classes: 'ansi-green bold' },
            { text: ' it ', classes: '' },
            { text: 'works', classes: 'dim' },
        ],
    );
});

test('other terminal codes are dropped', () => {
    assert.deepEqual(readColours('\u001b[2K\u001b[38;5;12mhi'), [
        { text: 'hi', classes: '' },
    ]);
});

test('groups and messages are told from text', () => {
    assert.deepEqual(readLine('::group::Install'), {
        kind: 'group',
        text: 'Install',
    });
    assert.deepEqual(readLine('::error file=a.php,line=1::Broken'), {
        kind: 'error',
        text: 'Broken',
    });
    assert.deepEqual(readLine('Tests:: 5'), {
        kind: 'line',
        text: 'Tests:: 5',
    });
});
