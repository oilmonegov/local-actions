import { h } from './dom.js';

/** One of a few, side by side. The mark behind the chosen one slides along. */
export const choice = ({ name, options, value, onChange }) =>
    h(
        'ui-segmented-control',
        { 'aria-label': name, '.value': String(value), onvaluechange: ({ detail }) => detail.value && onChange(detail.value) },
        h('ui-segmented-control-indicator', { 'data-own': true }),
        Object.entries(options).map(([key, word]) => h('ui-segmented-control-item', { 'data-key': key, value: key }, word)),
    );
