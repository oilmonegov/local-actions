import { readColours, readLine } from './log.js';

/*
 * Reads a log into parts that can be drawn as what they are: a list of tests, a result, a comparison, a piece of code.
 * Only what is beyond doubt gets a part of its own. The rest stays text, and no line is ever left out.
 * No drawing here, so it can be tested.
 */

/** Text is cut into pieces, so that a log that grows only draws its last piece again. */
const PIECE = 150;
/** From here on, silence is worth a word. */
const QUIET = 5_000;

export const plainOf = (text) => readColours(text).map((part) => part.text).join('');

const number = (text) => Number(String(text).replaceAll(',', ''));

function milliseconds(text) {
    const [, value, unit] = /^([\d.]+)\s*(ms|s|m)?/.exec(text?.trim() ?? '') ?? [];

    return value ? Number(value) * ({ s: 1000, m: 60_000 }[unit] ?? 1) : null;
}

/** One check with its ending, as test runners write them. */
function readTest(text) {
    const marked = /^\s*([✔✓√✖✗✕×⨯❯↓﹣])\s+(.*\S)\s*$/u.exec(text);

    if (marked) {
        const [, mark, rest] = marked;

        // An arrow is also used to point at things, and "failing tests:" is a title.
        if (rest.endsWith(':') || (mark === '❯' && !/\d+ failed/.test(rest))) {
            return null;
        }

        const timed = /^(.*\S)\s+\(?([\d.]+\s?m?s)\)?$/.exec(rest);

        return {
            state: '✔✓√'.includes(mark) ? 'success' : '↓﹣'.includes(mark) ? 'skipped' : 'failure',
            name: timed?.[1] ?? rest,
            took: milliseconds(timed?.[2]),
        };
    }

    const go = /^\s*--- (PASS|FAIL|SKIP): (\S+) \(([\d.]+s)\)$/.exec(text);

    if (go) {
        return { state: { PASS: 'success', FAIL: 'failure', SKIP: 'skipped' }[go[1]], name: go[2], took: milliseconds(go[3]) };
    }

    const python = /^(\S+::\S.*?) (PASSED|FAILED|SKIPPED|ERROR)(?:\s+\[\s*\d+%\])?$/.exec(text);

    if (python) {
        return { state: { PASSED: 'success', SKIPPED: 'skipped' }[python[2]] ?? 'failure', name: python[1], took: null };
    }

    const tap = /^\s*(not )?ok \d+ - (.+?)( # SKIP.*)?$/i.exec(text);

    return tap ? { state: tap[3] ? 'skipped' : tap[1] ? 'failure' : 'success', name: tap[2], took: null } : null;
}

const endings = { pass: 'passed', passed: 'passed', fail: 'failed', failed: 'failed', skipped: 'skipped', skip: 'skipped', todo: 'todo', cancelled: 'cancelled', errors: 'failed', error: 'failed' };

const countsOf = (text) => {
    const counts = {};

    for (const [, count, word] of text.matchAll(/([\d,]+) (passed|failed|skipped|todo|errors?)\b/g)) {
        counts[endings[word]] = (counts[endings[word]] ?? 0) + number(count);
    }

    return Object.keys(counts).length ? counts : null;
};

/** The sum at the end: node, Vitest, Jest, Pest, PHPUnit and pytest. */
function readResult(text) {
    const node = /^(?:ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/.exec(text);

    if (node) {
        const [, word, count] = node;

        return word === 'duration_ms' ? { took: Number(count) } : endings[word] ? { tests: { [endings[word]]: Number(count) } } : {};
    }

    const named = /^\s*(Test Files|Test Suites|Tests|Snapshots):?\s+(.+)$/.exec(text);
    const counts = named && countsOf(named[2]);

    if (counts) {
        return named[1] === 'Tests' ? { tests: counts } : named[1] === 'Snapshots' ? {} : { files: counts };
    }

    const unit = /^(?:OK \((\d+) tests?, \d+ assertions?\)|Tests: (\d+), Assertions: \d+(.*)\.)$/.exec(text);

    if (unit) {
        const part = (word) => Number(new RegExp(`${word}: (\\d+)`).exec(unit[3] ?? '')?.[1] ?? 0);
        const failed = part('Failures') + part('Errors');
        const skipped = part('Skipped');

        return { tests: { failed, skipped, passed: Number(unit[1] ?? unit[2]) - failed - skipped } };
    }

    const python = /^=+ (.*\b(?:passed|failed|errors?|skipped)\b.*) in ([\d.]+s).*=+$/.exec(text);

    return python ? { tests: countsOf(python[1]) ?? {}, took: milliseconds(python[2]) } : null;
}

/** Lines that only mean something next to a result: "Duration  3.2s". */
const readTook = (text) => {
    const found = /^\s*(?:Duration|Time):?\s+([\d.]+\s?m?s)\b/.exec(text);

    return found ? { took: milliseconds(found[1]) } : /^\s*Start at\s+[\d:]+$/.test(text) ? {} : null;
};

/** What was expected against what there was. */
function readComparison(text) {
    const sentence = /^\s*(?:\w*Error: )?expected (.+?) to (?:strictly |deeply |loosely )?(?:be|equal|match) (.+)$/.exec(text);

    if (sentence) {
        return { was: sentence[1], wanted: sentence[2] };
    }

    const unit = /^\s*Failed asserting that (.+?) (?:is identical to|matches expected|is equal to) (.+?)\.$/.exec(text);

    if (unit) {
        return { was: unit[1], wanted: unit[2] };
    }

    // Node, for plain values: "0 !== 0.25". Anything else could be code.
    const value = String.raw`(-?[\d.]+n?|'[^']*'|"[^"]*"|true|false|null|undefined|NaN)`;
    const node = new RegExp(`^\\s*${value} !==? ${value}$`).exec(text);

    if (node) {
        return { was: node[1], wanted: node[2] };
    }

    const [, word, said] = /^\s*(Expected|Received): +(\S.*)$/.exec(text) ?? [];

    return word ? { [word === 'Expected' ? 'wanted' : 'was']: said } : null;
}

/** A line of a piece of code with its number, or the arrow under one. */
function readCode(text, last) {
    const line = /^\s*([>➜❯]?)\s*(\d+)\s?[|│▕](.*)$/.exec(text);

    if (line) {
        return { number: Number(line[2]), code: line[3], isMarked: Boolean(line[1]) };
    }

    return last?.kind === 'code' && /^\s*[|│▕]\s*[\^~]/.test(text) ? { arrow: true } : null;
}

/** One line of a stack trace. "own" is a file of the project, and not of Node or a package. */
function readFrame(text) {
    const found = /^\s+at (?:(.+) \()?((?:file:\/\/|node:)?[^\s()]+:\d+(?::\d+)?)\)?$/.exec(text);

    if (!found) {
        return null;
    }

    // A job has its code in a folder of its own, which says nothing to a reader.
    const place = found[2].replace(/^file:\/\//, '').replace(/^\/data\/work\/\d+\/[^/]+\//, '');

    return { call: found[1] ?? null, place, isOwn: !/^node:|node_modules\//.test(place) };
}

/** What act says while it makes the machine. */
function readSetup(text) {
    const image = /image=(\S+)/.exec(text)?.[1];

    if (/^\s*🚀/u.test(text)) {
        return { step: 'machine', what: image };
    }

    const docker = /^\s*🐳\s+docker (\w+)/u.exec(text);

    if (docker) {
        return { pull: { step: 'image', what: image }, create: { step: 'machine', what: image }, run: { step: 'machine', what: image } }[docker[1]] ?? { step: 'other' };
    }

    const clone = /^\s*☁\s+git clone '(?:https?:\/\/[^/]+\/)?([^']+?)(?:\.git)?' # ref=(\S*)/u.exec(text);

    if (clone) {
        return { step: 'action', what: `${clone[1]} ${clone[2]}`.trim() };
    }

    return /^Cleaning up container for job/.test(text) ? { step: 'clean' } : /^⭐ Run (Set up|Complete) job$/u.test(text) ? { step: 'other' } : null;
}

/** What a package manager did. */
function readPackages(text) {
    const npm = /^(?:added ([\d,]+) packages?)?.*?(?:audited ([\d,]+) packages?)? in ([\d.]+m?s)$/.exec(text);

    if (npm && (npm[1] || npm[2])) {
        return { added: number(npm[1] ?? 0), looked: npm[2] ? number(npm[2]) : null, took: milliseconds(npm[3]) };
    }

    const composer = /^Package operations: (\d+) installs?, (\d+) updates?, (\d+) removals?$/.exec(text);

    if (composer) {
        return { added: Number(composer[1]) + Number(composer[2]) };
    }

    const pip = /^Successfully installed (\S.*)$/.exec(text);

    if (pip) {
        return { added: pip[1].split(' ').length };
    }

    const weak = /^(?:found )?([\d,]+) (?:(low|moderate|high|critical) severity )?vulnerabilit(?:y|ies)(?: \((.+)\))?$/.exec(text);

    return weak ? { weak: number(weak[1]), level: weak[2] ?? weak[3] ?? null } : null;
}

/** "node: v24.24.0": the versions that a job works with. */
function readVersion(text) {
    const found = /^\s*([A-Za-z][\w .+-]{0,22}?)(?:: | version )v?(\d+(?:\.[\w-]+)+)$/.exec(text);

    return found ? { name: found[1], version: found[2] } : null;
}

const readCommand = (text) => {
    const found = /^\[command\](.+)$/.exec(text);

    return found ? { command: found[1] } : null;
};

const readers = [
    ['setup', readSetup],
    ['command', readCommand],
    ['result', (text, last) => readResult(text) ?? (last?.kind === 'result' ? readTook(text) : null)],
    ['tests', readTest],
    ['comparison', readComparison],
    ['code', readCode],
    ['trace', readFrame],
    ['packages', readPackages],
    ['versions', readVersion],
];

/** The file and line that a message is about: "::error file=a.php,line=1::". */
function placeOf(text) {
    const [, attributes = ''] = /^::\w+ ([^:]*)::/.exec(text) ?? [];
    const read = (name) => new RegExp(`(?:^|,)\\s*${name}=([^,]+)`).exec(attributes)?.[1];
    const file = read('file');

    return file ? [file, read('line')].filter(Boolean).join(':') : null;
}

/** Takes lines one by one. "blocks" is what they are so far, and only the last one still changes. */
export function readBlocks(lines = []) {
    const blocks = [];
    let group = null;
    let before = null;

    function add(kind, item, line) {
        const last = blocks.at(-1);

        // A comparison is full when it has both sides.
        const isFull = kind === 'text' ? last?.items.length >= PIECE : kind === 'comparison' ? last?.items.some((one) => Object.keys(item).some((side) => side in one)) : kind === 'message';

        if (last?.kind === kind && !isFull) {
            last.items.push(item);
            last.lines.push(line);
        } else {
            blocks.push({ kind, items: [item], lines: [line] });
        }
    }

    function push(line) {
        const { kind, text } = readLine(line.text);

        if (before !== null && line.time - before >= QUIET && !group) {
            blocks.push({ kind: 'quiet', took: line.time - before, items: [], lines: [] });
        }

        before = line.time;

        if (kind === 'group') {
            group = { kind: 'group', title: text, items: [], lines: [line], inner: readBlocks(), isOpen: true };
            blocks.push(group);
        } else if (group) {
            group.lines.push(line);

            if (kind === 'endgroup') {
                group.isOpen = false;
                group = null;
            } else {
                group.inner.push(line);
                group.hasProblem ||= kind === 'error';
            }
        } else if (['error', 'warning', 'notice'].includes(kind)) {
            add('message', { level: kind, text, place: placeOf(line.text) }, line);
        } else if (kind === 'debug' || kind === 'endgroup') {
            add('text', { kind: 'debug', text }, line);
        } else {
            const plain = plainOf(text);
            const last = blocks.at(-1);

            // An empty line belongs to what is above it.
            if (!plain.trim() && last) {
                last.lines.push(line);
                last.items.push(...(last.kind === 'text' ? [{ kind: 'line', text: '' }] : []));

                return;
            }

            for (const [name, read] of readers) {
                const item = read(plain, last);

                if (item) {
                    add(name, item, line);

                    return;
                }
            }

            add('text', { kind: 'line', text }, line);
        }
    }

    lines.forEach(push);

    return { blocks, push };
}

/** The sum of a result: later numbers go before earlier ones. */
export function resultOf({ items }) {
    const all = { tests: {}, files: null, took: null };

    for (const { tests, files, took } of items) {
        Object.assign(all.tests, tests);
        all.files = files ?? all.files;
        all.took = took ?? all.took;
    }

    // Stopped tests did not pass, and planned ones did not run.
    const { cancelled = 0, todo = 0, ...tests } = all.tests;
    tests.failed = cancelled ? (tests.failed ?? 0) + cancelled : tests.failed;
    tests.skipped = todo ? (tests.skipped ?? 0) + todo : tests.skipped;

    return { ...all, tests: Object.fromEntries(Object.entries(tests).filter(([, count]) => count !== undefined)) };
}

/** Where two values part: the same start, what differs, and the same end. */
export function differ(one, other) {
    const shortest = Math.min(one.length, other.length);
    let start = 0;
    let end = 0;

    while (start < shortest && one[start] === other[start]) {
        start++;
    }

    while (end < shortest - start && one.at(-1 - end) === other.at(-1 - end)) {
        end++;
    }

    return [one, other].map((text) => [text.slice(0, start), text.slice(start, text.length - end), text.slice(text.length - end)]);
}

/** Cuts plain text at what a reader looks for: addresses, files with a line, and words that say how it went. */
export function wordsOf(text) {
    const parts = [];
    let from = 0;
    const pattern = /(?<link>https?:\/\/[^\s'"<>)\]]+)|(?<file>(?:[\w.@-]+\/)*[\w.@-]+\.[a-z]{1,5}:\d+(?::\d+)?)|(?<bad>\b(?:error|failed|failure|fatal)\b)|(?<warn>\b(?:warning|deprecated)\b)|(?<took>\b\d+(?:\.\d+)?\s?(?:ms|s|[kKMG]i?B)\b)/gi;

    for (const found of text.matchAll(pattern)) {
        const [kind] = Object.entries(found.groups).find(([, value]) => value);
        // "0 errors" and "no error" are good news.
        const isNone = kind === 'bad' && /\b(?:0|no|without)\s$/i.test(text.slice(0, found.index));

        if (!isNone) {
            parts.push({ kind: 'plain', text: text.slice(from, found.index) }, { kind, text: found[0] });
            from = found.index + found[0].length;
        }
    }

    return [...parts, { kind: 'plain', text: text.slice(from) }].filter((part) => part.text);
}
