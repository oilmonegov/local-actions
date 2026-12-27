import { differ, plainOf, resultOf, wordsOf } from './blocks.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { readColours } from './log.js';
import { plural } from './say.js';

/* The parts of a log as they are drawn: one function for each kind that blocks.js finds. */

/** So many tests are listed by name. More become a wall of small squares. */
const FEW = 12;
const WALL = 900;

const took = (time) => (time === null || time === undefined ? '' : time < 1000 ? `${time < 10 ? time.toFixed(1) : Math.round(time)} ms` : time < 60_000 ? `${(time / 1000).toFixed(1)} s` : `${Math.floor(time / 60_000)}m ${Math.round((time % 60_000) / 1000)}s`);

/** The text of a line with its own colours, or with ours when it has none. */
export function written(text) {
    const parts = readColours(text);

    if (parts.some(({ classes }) => classes)) {
        return parts.map(({ text: part, classes }) => (classes ? h('span', { class: classes }, part) : part));
    }

    return wordsOf(parts.map((part) => part.text).join('')).map(({ kind, text: part }) =>
        kind === 'link' ? h('a', { href: part, target: '_blank', rel: 'noreferrer' }, part) : kind === 'plain' ? part : h('span', { class: `word-${kind}` }, part),
    );
}

const copy = (onCopy, text, name = 'Copy') => onCopy && h('button', { class: 'button small', type: 'button', onclick: () => onCopy(text, 'Copied.') }, name);

const testRow = ({ state, name, took: time }, slowest) =>
    h(
        'li',
        { class: `is-${state}` },
        icon(state, 14),
        h('span', { class: 'text' }, name),
        slowest && time ? h('i', { class: 'length', 'aria-hidden': 'true', style: `--part:${Math.max(1, (time / slowest) * 100).toFixed(0)}%` }) : null,
        h('span', { class: 'time' }, took(time)),
    );

/** Without the empty lines around it, and never two in a row. */
function trimmed(items) {
    const isEmpty = (item) => !item || !item.text.trim();
    const last = items.findLastIndex((item) => !isEmpty(item));

    return items.slice(0, last + 1).filter((item, index) => !isEmpty(item) || !isEmpty(items[index - 1]));
}

const frame = ({ call, place }, onCopy) =>
    h('li', {}, h('button', { class: 'place', type: 'button', title: 'Copy the place', onclick: () => onCopy?.(place, 'Copied the place.') }, place), call ? h('span', {}, call) : null);

const drawings = {
    text: ({ items }) => h('pre', {}, trimmed(items).map(({ kind, text }) => h('span', { class: kind === 'debug' ? 'dim' : null }, written(text), '\n'))),

    quiet: ({ took: time }) => h('p', {}, `Nothing written for ${took(time).replace('.0 s', ' s')}`),

    trace({ items }, { onCopy }) {
        const own = items.filter(({ isOwn }) => isOwn);
        const others = items.filter(({ isOwn }) => !isOwn);

        return [
            own.length ? h('ul', { class: 'is-failure' }, own.map((item) => frame(item, onCopy))) : null,
            others.length
                ? h('details', { class: 'names' }, h('summary', {}, `${plural(others.length, own.length ? 'more step' : 'step')} in Node and packages`), h('ul', { class: 'is-idle' }, others.map((item) => frame(item, onCopy))))
                : null,
        ];
    },

    command: ({ items }, { onCopy }) => items.map(({ command }) => h('div', { class: 'prompt' }, h('code', {}, command), copy(onCopy, command))),

    versions: ({ items }) => h('dl', {}, items.map(({ name, version }) => h('div', {}, h('dt', {}, name), h('dd', {}, version)))),

    setup({ items }) {
        const of = (step) => [...new Set(items.filter((item) => item.step === step).map(({ what }) => what).filter(Boolean))];
        const rows = [
            ['Got the machine', of('image')],
            ['Started it', of('image').length ? [] : of('machine'), items.some(({ step }) => step === 'machine')],
            [of('action').length === 1 ? 'Fetched an action' : 'Fetched the actions', of('action')],
            ['Put the machine away', [], items.some(({ step }) => step === 'clean')],
        ].filter(([, names, isThere]) => names.length || isThere);

        return rows.length
            ? h('ul', {}, rows.map(([words, names]) => h('li', {}, icon('success', 14), h('span', {}, words), names.map((name) => h('code', {}, name)))))
            : h('p', {}, 'Ready');
    },

    packages: ({ items }) =>
        h(
            'ul',
            {},
            items.map(({ added, looked, took: time, weak, level }) =>
                weak === undefined
                    ? h('li', { class: 'is-success' }, icon('success', 14), h('strong', {}, added ? `${plural(added, 'package')} installed` : 'Nothing new to install'), looked ? h('span', {}, `${looked.toLocaleString('en')} looked at`) : null, h('span', { class: 'time' }, took(time)))
                    : h('li', { class: weak ? 'is-warn' : 'is-success' }, h('i', { class: 'spot' }), h('strong', {}, weak ? `${weak} known ${weak === 1 ? 'weakness' : 'weaknesses'}` : 'No known weaknesses'), weak && level ? h('span', {}, level) : null),
            ),
        ),

    tests({ items }) {
        const slowest = Math.max(0, ...items.map((item) => item.took ?? 0));

        if (items.length <= FEW) {
            return h('ul', { class: 'checks' }, items.map((item) => testRow(item, items.length > 1 ? slowest : 0)));
        }

        const failed = items.filter(({ state }) => state === 'failure');
        const slow = items.filter((item) => item.took).toSorted((one, other) => other.took - one.took).slice(0, 3);
        const passed = items.filter(({ state }) => state === 'success').length;

        return h(
            'div',
            { class: 'wall-of' },
            h('p', { class: 'sum' }, h('strong', {}, `${passed.toLocaleString('en')} passed`), failed.length ? h('strong', { class: 'is-failure' }, `${failed.length} failed`) : null),
            h('div', { class: 'wall', 'aria-hidden': 'true' }, items.slice(0, WALL).map(({ state, name }) => h('i', { class: `is-${state}`, title: name }))),
            items.length > WALL ? h('small', {}, `and ${items.length - WALL} more`) : null,
            failed.length ? h('ul', { class: 'checks' }, failed.slice(0, 50).map((item) => testRow(item))) : null,
            slow.length === 3 ? h('div', { class: 'slow' }, h('h4', {}, 'Took longest'), h('ul', { class: 'checks' }, slow.map((item) => testRow(item, slowest)))) : null,
            // Made when it is opened: it can be thousands.
            h(
                'details',
                {
                    class: 'names',
                    ontoggle: ({ target }) => target.open && target.querySelector('ul').replaceChildren(...items.map((item) => testRow(item, slowest))),
                },
                h('summary', {}, `All ${items.length.toLocaleString('en')} by name`),
                h('ul', { class: 'checks', 'data-own': true }),
            ),
        );
    },

    result(block) {
        const { tests, files, took: time } = resultOf(block);
        const { passed = 0, failed = 0, skipped = 0 } = tests;
        const all = passed + failed + skipped;
        const said = [
            ['success', passed, 'passed'],
            ['failure', failed, 'failed'],
            ['skipped', skipped, 'left out'],
        ].filter(([, count]) => count);

        return h(
            'div',
            { class: `score is-${failed ? 'failure' : 'success'}` },
            h(
                'p',
                {},
                all ? said.map(([state, count, word]) => h('span', { class: `is-${state}` }, h('b', {}, count.toLocaleString('en')), ` ${word}`)) : h('span', {}, 'No tests'),
                files ? h('small', {}, `in ${(Object.values(files).reduce((sum, count) => sum + count, 0)).toLocaleString('en')} files`) : null,
                time ? h('span', { class: 'time' }, took(time)) : null,
            ),
            all ? h('div', { class: 'meter', 'aria-hidden': 'true' }, said.map(([state, count]) => h('i', { class: `is-${state}`, style: `flex-grow:${count}` }))) : null,
        );
    },

    comparison({ items }) {
        const { wanted = '', was = '' } = Object.assign({}, ...items);
        const [there, here] = differ(wanted, was);
        const side = (state, words, [start, middle, end]) =>
            h('div', { class: `is-${state}` }, h('dt', {}, words), h('dd', {}, h('code', {}, start, middle ? h('mark', {}, middle) : null, end)));

        return h('dl', {}, wanted ? side('success', 'It should be', there) : null, was ? side('failure', 'It was', here) : null);
    },

    code({ items }) {
        const isHit = (index) => items[index].isMarked || items[index + 1]?.arrow;

        return h(
            'ol',
            {},
            items.map(({ number, code, arrow }, index) => (arrow ? null : h('li', { class: isHit(index) ? 'hit' : null }, h('span', { class: 'at' }, number), h('code', {}, code)))),
        );
    },

    message: ({ items }, { onCopy }) =>
        items.map(({ level, text, place }) => [
            h('strong', {}, { error: 'Went wrong', warning: 'Look at this', notice: 'Good to know' }[level]),
            place ? h('button', { class: 'place', type: 'button', title: 'Copy the place', onclick: () => onCopy?.(place, 'Copied the place.') }, place) : null,
            h('p', {}, plainOf(text)),
        ]),

    group: ({ title, inner, isOpen, lines }, tools) => [
        h('summary', {}, h('span', { class: 'text' }, title), h('small', {}, isOpen ? 'still writing' : plural(Math.max(0, lines.length - 2), 'line'))),
        h('div', { class: 'blocks' }, inner.blocks.map((block) => drawBlock(block, tools))),
    ],
};

/** @param {{onCopy?: Function}} tools */
export function drawBlock(block, tools = {}) {
    const isGroup = block.kind === 'group';
    const level = block.kind === 'message' ? ` is-${block.items[0].level}` : '';

    return h(isGroup ? 'details' : 'div', { class: `block ${block.kind}${level}`, open: isGroup && Boolean(block.hasProblem) }, drawings[block.kind](block, tools));
}
