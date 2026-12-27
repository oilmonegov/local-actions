import { plainOf, readBlocks } from './blocks.js';
import { h, morph } from './dom.js';
import { drawBlock, written } from './parts.js';

/*
 * The log of a step on the screen: read into parts, or exactly as it was written. Lines arrive in handfuls while the
 * step runs, and only the last part is drawn again.
 */

const logs = new WeakMap();
const wide = matchMedia('(min-width: 1081px)');

/** What scrolls: the pane of the log on a wide screen, and the page on a small one. */
export const scrollerOf = (box) => (wide.matches ? box.closest('.pane') : null) ?? document.scrollingElement;

const isAtEnd = (scroller) => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;

export const isKnown = (box) => logs.has(box);
export const forget = (box) => logs.delete(box);

/** Scrolling that we do ourselves does not fold the summary away. */
export function toEnd(scroller) {
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dataset.ours = Math.round(scroller.scrollTop);
}

/**
 * @param {{ask: Function, address: string, step: object, look: {raw: boolean, find: string}, onCopy: Function}} given
 */
export async function openLog(box, given) {
    if (logs.has(box)) {
        return;
    }

    const log = { ...given, first: 0, lines: [], late: [], reader: null, drawn: 0 };
    logs.set(box, log);
    box.replaceChildren(h('p', { class: 'none' }, 'Reading the log'));
    const { from, lines } = await given.ask(given.address);

    if (logs.get(box) !== log) {
        return;
    }

    const { late } = log;
    log.first = from;
    log.lines = lines;
    log.late = null;
    late.forEach((some) => take(log, some));
    draw(box, log);
    const scroller = scrollerOf(box);

    if (given.step.status === 'in_progress') {
        if (wide.matches) {
            toEnd(scroller);
        }
    } else if (given.step.conclusion === 'failure') {
        const problem = box.querySelector('.block.comparison, .block.message.is-error, .checks .is-failure');
        problem?.scrollIntoView({ block: 'center' });
        scroller.dataset.ours = Math.round(scroller.scrollTop);
    }
}

/** Lines can arrive twice, from the database and from the live stream. "from" says where they belong. */
function take(log, { from, lines }) {
    const fresh = lines.slice(Math.max(0, log.first + log.lines.length - from));
    log.lines.push(...fresh);

    return fresh;
}

export function addLines(box, some) {
    const log = logs.get(box);

    if (!log) {
        return;
    }

    if (log.late) {
        log.late.push(some);

        return;
    }

    const scroller = scrollerOf(box);
    const wasAtEnd = isAtEnd(scroller);
    const fresh = take(log, some);

    if (log.look.raw || log.look.find || !log.reader || !log.drawn) {
        draw(box, log);
    } else {
        fresh.forEach(log.reader.push);
        drawBlocks(box.querySelector(':scope > .blocks'), log);
    }

    if (wasAtEnd && wide.matches) {
        toEnd(scroller);
    }
}

/** Another way to look at it, or another word to find. */
export function lookAgain(box, look) {
    const log = logs.get(box);

    if (log) {
        log.look = look;

        if (!log.late) {
            draw(box, log);
        }
    }
}

function drawBlocks(holder, log) {
    const { blocks } = log.reader;

    // The last part that was drawn may have grown.
    for (let index = Math.max(0, log.drawn - 1); index < blocks.length; index++) {
        const next = drawBlock(blocks[index], log);
        const there = holder.children[index];

        if (there) {
            morph(there, next);
        } else {
            holder.append(next);
        }
    }

    log.drawn = blocks.length;
}

function marked(text, find) {
    const parts = [];
    const [low, wanted] = [text.toLowerCase(), find.toLowerCase()];
    let from = 0;

    for (let at = low.indexOf(wanted); at >= 0; at = low.indexOf(wanted, from)) {
        parts.push(text.slice(from, at), h('mark', {}, text.slice(at, at + find.length)));
        from = at + find.length;
    }

    return [...parts, text.slice(from)];
}

const row = (log, index, content) =>
    h('div', { class: 'line', title: new Date(log.lines[index].time).toLocaleTimeString() }, h('span', { class: 'at' }, log.first + index + 1), h('span', {}, content));

function draw(box, log) {
    const { look, step } = log;
    log.reader = null;
    log.drawn = 0;

    if (look.find) {
        const found = log.lines.map(({ text }, index) => [plainOf(text), index]).filter(([text]) => text.toLowerCase().includes(look.find.toLowerCase()));
        box.replaceChildren(
            h('p', { class: 'none' }, found.length ? `${found.length} of ${log.lines.length} lines` : 'Not in this step.'),
            h('div', { class: 'raw' }, found.slice(0, 500).map(([text, index]) => row(log, index, marked(text, look.find)))),
        );

        return;
    }

    const parts = [];

    if (step.command) {
        const command = step.command.trim();
        parts.push(h('div', { class: 'prompt own' }, h('code', {}, command), h('button', { class: 'button small', type: 'button', onclick: () => log.onCopy(command, 'Copied the command.') }, 'Copy')));
    }

    if (log.first > 0) {
        const button = h('button', { class: 'button small', type: 'button' }, `Show the ${log.first.toLocaleString('en')} lines before`);
        button.onclick = async () => {
            button.disabled = true;
            const { lines } = await log.ask(`${log.address}&from=0&limit=${log.first}`);
            log.lines.unshift(...lines);
            log.first = 0;
            draw(box, log);
        };
        parts.push(button);
    }

    if (!log.lines.length) {
        parts.push(h('p', { class: 'none' }, step.status === 'completed' ? 'It wrote nothing.' : 'Nothing written yet.'));
    }

    if (look.raw) {
        box.replaceChildren(...parts, h('div', { class: 'raw' }, log.lines.map(({ text }, index) => row(log, index, written(text)))));

        return;
    }

    const holder = h('div', { class: 'blocks' });
    box.replaceChildren(...parts, holder);
    log.reader = readBlocks(log.lines);
    drawBlocks(holder, log);
}
