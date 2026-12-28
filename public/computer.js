import { choice } from './choice.js';
import { h } from './dom.js';
import { sayComputer } from './say.js';
import { size } from './time.js';

/* This computer, as a panel of settings: how it does, and how much of it the jobs may use. What you change counts at once. */

const heats = ['Cool', 'Warm', 'Hot', 'Very hot', 'Too hot'];

const signs = {
    heat: 'M10 13.8V5.5a2 2 0 1 1 4 0v8.3a4 4 0 1 1-4 0M12 9v8',
    memory: 'M4 7h16v9H4zM7.5 10v3M12 10v3M16.5 10v3M7 16v2.5M12 16v2.5M17 16v2.5',
    docker: 'm12 3.5 7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7zM4.5 7.7l7.5 4.2 7.5-4.2M12 11.9v8.6',
    processors: 'M7 7h10v10H7zM10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3',
    jobs: 'M5 6.5h14M5 12h14M5 17.5h8',
    watch: 'M7 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M7 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M17 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M7 8.5v7M17 10.5c0 3-4 3-10 3',
    report: 'M12 19V6M6.5 11 12 5.5l5.5 5.5',
};

const sign = (name) => h('svg', { class: 'emblem', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, h('path', { d: signs[name] }));

/** The last minutes as a line. */
function curve(values) {
    const all = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
    const points = all.map((value, index) => `${((index / (all.length - 1)) * 100).toFixed(1)} ${(27 - Math.min(1, Math.max(0, value)) * 25).toFixed(1)}`);

    return h(
        'svg',
        { class: 'curve', viewBox: '0 0 100 28', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        h('path', { class: 'under', d: `M0 28L${points.join('L')}L100 28Z` }),
        h('path', { class: 'over', d: `M${points.join('L')}` }),
    );
}

/** The computer itself. Its screen has a place for every job that may run, and a busy place moves. */
function drawing(places, running) {
    const all = Math.min(8, Math.max(places, running, 1));
    const wide = Math.min(20, (92 - (all - 1) * 5) / all);
    const left = 70 - (all * wide + (all - 1) * 5) / 2;

    return h(
        'svg',
        { class: 'laptop', viewBox: '0 0 140 88', 'aria-hidden': 'true' },
        h('rect', { class: 'case', x: 16, y: 3, width: 108, height: 70, rx: 7 }),
        h('rect', { class: 'screen', x: 20.5, y: 7.5, width: 99, height: 61, rx: 3.5 }),
        Array.from({ length: all }, (_, index) =>
            h('rect', {
                'data-key': `place-${index}`,
                class: `place${index < running ? ' on' : ''}`,
                x: (left + index * (wide + 5)).toFixed(1),
                y: 24,
                width: wide.toFixed(1),
                height: 28,
                rx: 3,
                style: `--place:${index}`,
            }),
        ),
        h('path', { class: 'case', d: 'M4 75h132v2.5a7 7 0 0 1-7 7H11a7 7 0 0 1-7-7z' }),
        h('path', { class: 'notch', d: 'M58 75h24a4 4 0 0 1-4 3.5H62a4 4 0 0 1-4-3.5' }),
    );
}

const gauge = (key, name, value, note, level, picture) =>
    h(
        'div',
        { class: `setting gauge is-${level}`, 'data-key': key },
        h('dt', {}, sign(key), name),
        h('dd', {}, picture, h('span', {}, value, note ? h('small', {}, note) : null)),
    );

/** What the reader is sliding to, until it is saved. */
const sliding = {};
const timers = {};

function slider(name, key, title, budget, tell, onBudget) {
    const value = sliding[name] ?? Math.round(budget[name] * 100);

    return h(
        'div',
        { class: 'setting range', 'data-key': name },
        h('span', { class: 'name' }, sign(key), title),
        h('output', {}, tell(value / 100)),
        h(
            'ui-slider',
            {
                min: 10,
                max: 100,
                step: 5,
                '.value': value,
                onvaluechange({ currentTarget, detail }) {
                    sliding[name] = detail.value;
                    currentTarget.parentElement.querySelector('output').textContent = tell(detail.value / 100);
                    clearTimeout(timers[name]);
                    timers[name] = setTimeout(async () => {
                        await onBudget({ [name]: detail.value / 100 });

                        if (sliding[name] === detail.value) {
                            delete sliding[name];
                        }
                    }, 350);
                },
            },
            h('ui-slider-control', {}, h('ui-slider-track', {}, h('ui-slider-indicator'), h('ui-slider-thumb', { 'aria-label': title, 'data-own': true }))),
        ),
    );
}

const watched = (watch) => (Array.isArray(watch) ? watch.map((name) => (name === 'pulls' ? 'Pull requests' : name)).join(', ') : { all: 'Every push', pulls: 'Pull requests' }[watch] ?? 'Nothing');

export function computer(machine, samples, running, { onBudget, onSettings }) {
    if (!machine) {
        return null;
    }

    const { docker, host, budget, cpus, watch, github, holding } = machine;
    const level = (part) => (part > 0.9 ? 'bad' : part > 0.75 ? 'warn' : 'good');
    const steps = [1, 2, 3, 4, 'auto'];
    const of = (read) => curve(samples.map(read));
    const whole = docker.memoryTotal / 1024 ** 3;

    return h(
        'section',
        { class: 'computer', 'aria-labelledby': 'computer', 'data-key': 'computer' },
        h('header', {}, drawing(budget.jobs === 'auto' ? 0 : budget.jobs, running), h('h2', { id: 'computer' }, 'This computer'), h('p', {}, sayComputer(machine))),
        h(
            'dl',
            { class: 'group', 'data-key': 'gauges' },
            gauge(
                'heat',
                'Heat',
                host ? heats[host.heat] : 'Not known',
                host?.onBattery ? 'on battery' : null,
                host?.heat >= 2 ? 'bad' : host?.heat ? 'warn' : 'good',
                h('span', { class: 'steps', 'aria-hidden': 'true' }, heats.map((_, index) => h('i', { class: host && index <= host.heat ? 'on' : null }))),
            ),
            host &&
                gauge(
                    'memory',
                    'Memory',
                    `${Math.round(host.memoryFree * 100)}%`,
                    host.pressure >= 4 ? 'almost full' : 'free',
                    host.pressure >= 4 ? 'bad' : host.isShort ? 'warn' : level(1 - host.memoryFree),
                    of((one) => (one.host ? 1 - one.host.memoryFree : 0)),
                ),
            gauge('docker', 'Docker', size(docker.memoryFree), 'free', level(1 - docker.memoryFree / docker.memoryTotal), of((one) => 1 - one.docker.memoryFree / one.docker.memoryTotal)),
            gauge(
                'processors',
                'Processors',
                docker.busy === null ? cpus : `${Math.round(docker.busy * 100)}%`,
                docker.busy === null ? 'in all' : 'busy',
                level(docker.busy ?? 0),
                of((one) => one.docker.busy ?? 0),
            ),
        ),
        h('h3', {}, 'What jobs may use'),
        h(
            'div',
            { class: 'group', 'data-key': 'budget' },
            h(
                'div',
                { class: 'setting stacked', 'data-key': 'jobs' },
                h('span', { class: 'name' }, sign('jobs'), 'Jobs at once, at most'),
                choice({
                    name: 'Jobs at once, at most',
                    options: Object.fromEntries([...steps, ...(steps.includes(budget.jobs) ? [] : [budget.jobs])].map((jobs) => [jobs, jobs === 'auto' ? 'Auto' : String(jobs)])),
                    value: budget.jobs,
                    onChange: (jobs) => onBudget({ jobs: jobs === 'auto' ? jobs : Number(jobs) }),
                }),
                // A number that is not reached says why, or it looks as if it does nothing.
                holding ? h('p', { class: 'holding' }, h('strong', {}, `${running} for now.`), ` ${holding}`) : null,
            ),
            slider('cpuShare', 'processors', 'Processors', budget, (part) => `${(cpus * part).toFixed(1)} of ${cpus}`, onBudget),
            slider('memoryShare', 'docker', 'Memory', budget, (part) => `${(whole * part).toFixed(1)} of ${whole.toFixed(1)} GB`, onBudget),
        ),
        h('p', { class: 'hint' }, 'When it gets hot or full, fewer jobs go for a while.'),
        h(
            'div',
            { class: 'group', 'data-key': 'rest' },
            h('button', { class: 'setting', type: 'button', 'data-key': 'watch', onclick: onSettings }, h('span', { class: 'name' }, sign('watch'), 'Starts by itself'), h('span', { class: 'chosen' }, watched(watch))),
            github
                ? h(
                      'label',
                      { class: 'setting', id: 'report-to-github', 'data-key': 'report' },
                      h('span', { class: 'name' }, sign('report'), 'Report to GitHub'),
                      h('ui-switch', { '.checked': github.report, oncheckedchange: ({ detail }) => onBudget({ report: detail.checked }) }, h('ui-switch-thumb')),
                  )
                : null,
        ),
    );
}
