import { h } from './dom.js';

/* The fields of the dialogs: a list to choose from, and one to search in. */

function template(child) {
    const element = document.createElement('template');
    element.content.append(child);

    return element;
}

const words = ({ title, note }) => h('span', { class: 'words' }, h('span', { class: 'title' }, title), note ? h('small', {}, note) : null);

const labelsOf = (options) => {
    const labels = new Map(options.map(({ value, title }) => [value, title]));

    return (value) => labels.get(value) ?? value;
};

/** One of a list, or several of it. The button only shows the title, and the list says what each one means. */
export const select = ({ label, options, value, multiple, placeholder, align = 'start', onChange }) =>
    h(
        'ui-select',
        {
            multiple,
            placeholder,
            '.itemToLabel': labelsOf(options),
            '.defaultValue': value,
            onvaluechange: ({ detail }) => onChange(detail.value),
        },
        h('ui-select-label', {}, label),
        h('ui-select-trigger', {}, h('button', { type: 'button' }, h('ui-select-value'))),
        h(
            'ui-select-content',
            { hidden: true, align },
            options.map((one) =>
                h('ui-select-item', { value: one.value, label: one.title, disabled: one.disabled }, words(one), h('ui-select-item-indicator')),
            ),
        ),
    );

/** Branches and the like: more than one wants to scroll through. What is not in the list may be typed. */
export function search({ label, groups, value, multiple, placeholder, empty, onChange }) {
    const input = h('ui-combobox-input', {}, h('input', { placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' }));
    const list = h('ui-combobox-list');
    const field = h(
        'ui-combobox',
        {
            multiple,
            'allow-custom-value': true,
            'auto-highlight': true,
            '.defaultValue': value,
            onvaluechange: ({ detail }) => onChange?.(detail.value),
        },
        h('ui-combobox-label', {}, label),
        h(
            'div',
            { class: 'search' },
            multiple ? h('ui-combobox-chips', {}, input) : input,
            h('ui-combobox-trigger', {}, h('button', { type: 'button', 'aria-label': 'Show the list' })),
        ),
        h('ui-combobox-content', { hidden: true }, h('ui-combobox-empty', {}, empty), list),
        multiple
            ? template(h('ui-combobox-chip', {}, h('ui-combobox-chip-remove', {}, h('button', { type: 'button' }, h('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, h('path', { d: 'M3 3l6 6M9 3l-6 6' }))))))
            : null,
    );

    if (multiple) {
        // Who types a name and goes on to the next field means that name, without Enter too.
        let typed = '';
        field.addEventListener('input', ({ target }) => (typed = target.value.trim()));
        field.addEventListener('valuechange', () => (typed = ''));
        field.addEventListener('focusout', ({ relatedTarget }) => {
            if (typed && !field.contains(relatedTarget)) {
                field.api.setValue([...new Set([...field.value, ...typed.split(/[\s,]+/).filter(Boolean)])]);
            }
        });
    }

    /** What there is to choose from, which may be known only later. */
    field.fill = (found) => {
        field.itemToLabel = labelsOf(found.flatMap(({ options }) => options));
        list.replaceChildren(
            ...found
                .filter(({ options }) => options.length)
                .map((group, _, all) =>
                    h(
                        'ui-combobox-group',
                        {},
                        // One group alone is what the field already says.
                        all.length > 1 ? h('ui-combobox-group-label', {}, group.title) : null,
                        group.options.map((one) =>
                            h('ui-combobox-item', { value: one.value, label: one.title, keywords: one.note }, words(one), h('ui-combobox-item-indicator')),
                        ),
                    ),
                ),
        );
    };
    field.fill(groups);

    return field;
}
