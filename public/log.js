/* Reads a step's log: terminal colours, and the groups that GitHub folds. No drawing here, so it can be tested. */

// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[([\d;]*)m|\u001b\[[\d;?]*[A-Za-z]/g;
const NAMES = [
    'black',
    'red',
    'green',
    'yellow',
    'blue',
    'magenta',
    'cyan',
    'white',
];

/** @returns {{text: string, classes: string}[]} */
export function readColours(line) {
    const parts = [];
    let style = {};
    let from = 0;

    const add = (text) => {
        if (text) {
            parts.push({
                text,
                classes: Object.values(style).filter(Boolean).join(' '),
            });
        }
    };

    for (const found of line.matchAll(ESCAPE)) {
        add(line.slice(from, found.index));
        from = found.index + found[0].length;

        if (found[1] !== undefined) {
            style = restyle(style, found[1].split(';').map(Number));
        }
    }

    add(line.slice(from));

    return parts;
}

function restyle(before, codes) {
    let style = { ...before };

    for (let index = 0; index < codes.length; index++) {
        const code = codes[index];

        if (code === 0) {
            style = {};
        } else if (code === 1) {
            style.weight = 'bold';
        } else if (code === 2) {
            style.dim = 'dim';
        } else if (code === 22) {
            style.weight = style.dim = '';
        } else if (code === 39) {
            style.colour = '';
        } else if (code === 49) {
            style.ground = '';
        } else if (code === 38 || code === 48) {
            // 256 colours and true colour: we skip their numbers and keep the plain text colour.
            index += codes[index + 1] === 5 ? 2 : 4;
        } else if (code >= 30 && code <= 37) {
            style.colour = `ansi-${NAMES[code - 30]}`;
        } else if (code >= 90 && code <= 97) {
            style.colour = code === 90 ? 'dim' : `ansi-${NAMES[code - 90]}`;
        } else if (code >= 40 && code <= 47) {
            style.ground = `ansi-on-${NAMES[code - 40]}`;
        }
    }

    return style;
}

/** What a line is: the start or end of a group, a message, or plain text. */
export function readLine(text) {
    const [, mark, rest] =
        /^::(group|endgroup|error|warning|notice|debug)(?:\s[^:]*)?::(.*)$/s.exec(
            text,
        ) ?? [];

    return mark ? { kind: mark, text: rest } : { kind: 'line', text };
}
