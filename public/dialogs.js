import { choice } from './choice.js';
import { h } from './dom.js';
import { search, select } from './fields.js';

/* Starting a run, and the settings. Each is made anew when it opens. */

const dialog = document.querySelector('#dialog');

dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());

const cross = () => h('svg', { class: 'glyph', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, h('path', { d: 'M4 4l8 8M12 4l-8 8' }));

function open(title, form) {
    dialog.replaceChildren(
        h(
            'header',
            {},
            // Read first when it opens, and no field looks as if it was chosen already.
            h('h2', { id: 'dialog-title', tabindex: -1, autofocus: true }, title),
            h('button', { class: 'button quiet square', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, cross()),
        ),
        form,
    );
    dialog.showModal();
}

const footer = (word) =>
    h(
        'footer',
        {},
        h('p', { class: 'problem', role: 'alert' }),
        h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
        h('button', { class: 'button primary', type: 'submit' }, word),
    );

async function trying(form, task) {
    const place = form.querySelector('.problem');
    const button = form.querySelector('[type=submit]');
    place.textContent = '';
    button.disabled = true;

    try {
        await task();
    } catch (error) {
        place.textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

const form = (send, ...children) =>
    h(
        'form',
        {
            onsubmit(event) {
                event.preventDefault();
                void trying(event.currentTarget, send);
            },
        },
        children,
    );

const branchesOf = (names) => ({ title: 'Branches', options: names.map((name) => ({ value: name, title: name })) });

export async function openStart({ ask, post, onStarted }) {
    let [pulls, file, jobs] = [[], '', []];
    const what = h('div', { class: 'row' });
    const which = h('div', { class: 'row' });
    const note = h('small', { class: 'note' });
    const target = search({
        label: 'Branch or pull request',
        placeholder: 'Search, or type a name',
        empty: 'Not in the list. Press Enter to use this name.',
        groups: [],
        onChange: () => void trying(body, fill),
    });
    const pullOf = () => pulls.find(({ number }) => target.value === `#${number}`);

    function drawJobs(workflow) {
        jobs = [];
        which.hidden = !(workflow?.jobs.length > 1);
        which.replaceChildren(
            ...(which.hidden
                ? []
                : [
                      select({
                          label: 'Jobs',
                          multiple: true,
                          placeholder: `All ${workflow.jobs.length} jobs`,
                          options: workflow.jobs.map(({ id, name }) => ({ value: id, title: name })),
                          value: [],
                          onChange: (chosen) => (jobs = chosen),
                      }),
                      h('small', { class: 'note' }, 'What a job needs comes along.'),
                  ]),
        );
    }

    async function fill() {
        const asked = target.value;
        const found = await ask(`choices?branch=${encodeURIComponent(pullOf()?.branch ?? asked ?? '')}`);

        // Somebody was faster than the answer.
        if (target.value !== asked) {
            return;
        }

        pulls = found.pulls;
        target.fill([
            { title: 'Pull requests', options: pulls.map(({ number, title }) => ({ value: `#${number}`, title: `#${number}  ${title}` })) },
            branchesOf(found.branches),
        ]);

        if (!asked && found.branch) {
            target.api.setValue(found.branch);
        }

        const explain = () => {
            const workflow = found.workflows.find((one) => one.file === file);
            note.textContent = !workflow ? 'Counts for the merge check on GitHub.' : workflow.problem ? `Cannot be read: ${workflow.problem}` : 'One workflow alone does not count for the merge check.';
            drawJobs(workflow);
        };

        // The same choice stays, as long as this branch has it.
        file = found.workflows.some((one) => one.file === file) ? file : '';
        what.replaceChildren(
            select({
                label: 'What to run',
                value: file,
                options: [
                    { value: '', title: 'Everything a push starts', note: found.workflows.filter(({ events }) => events.some((event) => ['push', 'pull_request'].includes(event))).map(({ name }) => name).join(', ') },
                    ...found.workflows.map((one) => ({ value: one.file, title: one.name, note: one.file })),
                ],
                onChange(chosen) {
                    file = chosen ?? '';
                    explain();
                },
            }),
            note,
        );
        explain();
    }

    const body = form(
        async () => {
            const pull = pullOf();

            if (!target.value) {
                throw new Error('Choose a branch or a pull request.');
            }

            const runs = await post('runs', {
                ...(pull ? { pull: pull.number } : { branch: target.value }),
                ...(file ? { file } : {}),
                ...(jobs.length ? { jobs } : {}),
            });
            dialog.close();
            onStarted(runs);
        },
        h('div', { class: 'group' }, h('div', { class: 'row' }, target, h('small', { class: 'note' }, 'Runs its last commit. Changes that are not committed are left out.')), what, which),
        footer('Add to the queue'),
    );
    open('New run', body);
    await trying(body, fill);
}

const watches = (github) => [
    { value: 'all', title: 'Every push', note: 'To any branch of this repository' },
    { value: 'pulls', title: 'Pull requests', note: github ? 'Each new commit on an open one' : 'Start with "local-actions up --github" first', disabled: !github },
    { value: 'some', title: 'Some branches', note: 'Only the ones you name' },
    { value: 'none', title: 'Nothing', note: 'Only what you start yourself' },
];

export function openSettings(machine, { ask, post }) {
    const { budget, watch, github, cpus, docker } = machine;
    let [kind, jobs] = [Array.isArray(watch) ? 'some' : watch === false ? 'none' : watch, budget.jobs];
    const steps = [1, 2, 3, 4, 'auto'];
    const whole = docker.memoryTotal / 1024 ** 3;

    const range = (name, title, tell) => {
        const shown = h('output', {}, tell(budget[name]));

        return h(
            'div',
            { class: 'row range' },
            h('span', { class: 'name' }, title),
            shown,
            h(
                'ui-slider',
                { name, min: 10, max: 100, step: 5, 'default-value': Math.round(budget[name] * 100), onvaluechange: ({ detail }) => (shown.textContent = tell(detail.value / 100)) },
                h('ui-slider-control', {}, h('ui-slider-track', {}, h('ui-slider-indicator'), h('ui-slider-thumb', { 'aria-label': title }))),
            ),
        );
    };

    const branches = search({
        label: 'Branches',
        multiple: true,
        placeholder: 'Add a branch',
        empty: 'Not in the list. Press Enter to add it.',
        value: Array.isArray(watch) ? watch.filter((name) => name !== 'pulls') : [],
        groups: [],
    });
    const alsoPulls = h(
        'label',
        { class: 'row switch' },
        h('span', { class: 'words' }, h('span', { class: 'name' }, 'Also pull requests'), h('small', {}, 'Each new commit on an open one')),
        h('ui-switch', { name: 'alsoPulls', value: 'on', 'default-checked': Array.isArray(watch) && watch.includes('pulls') }, h('ui-switch-thumb')),
    );
    const named = h('div', { hidden: kind !== 'some' }, h('div', { class: 'row' }, branches), github ? alsoPulls : null);
    const body = form(
        async () => {
            const data = new FormData(body);
            const names = [...(kind === 'some' && github && data.has('alsoPulls') ? ['pulls'] : []), ...branches.value];

            if (kind === 'some' && !branches.value.length) {
                throw new Error('Name at least one branch.');
            }

            await post('settings', {
                jobs,
                cpuShare: Number(data.get('cpuShare')) / 100,
                memoryShare: Number(data.get('memoryShare')) / 100,
                watch: { all: 'all', pulls: 'pulls', none: false, some: names }[kind],
                ...(github ? { report: data.has('report') } : {}),
            });
            dialog.close();
        },
        h('h3', {}, 'Checks'),
        h(
            'div',
            { class: 'group' },
            h(
                'div',
                { class: 'row beside-label' },
                select({
                    label: 'Start by themselves',
                    align: 'end',
                    value: kind,
                    options: watches(github),
                    onChange(chosen) {
                        kind = chosen;
                        named.hidden = kind !== 'some';
                    },
                }),
            ),
            named,
            github
                ? h(
                      'label',
                      { class: 'row switch' },
                      h('span', { class: 'words' }, h('span', { class: 'name' }, 'Report to GitHub'), h('small', {}, `On ${github.repository}, under your name`)),
                      h('ui-switch', { name: 'report', value: 'on', 'default-checked': github.report }, h('ui-switch-thumb')),
                  )
                : null,
        ),
        h('h3', {}, 'What jobs may use'),
        h(
            'div',
            { class: 'group' },
            h(
                'div',
                { class: 'row beside-label' },
                h('span', { class: 'name' }, 'Jobs at once'),
                choice({
                    name: 'Jobs at once',
                    options: Object.fromEntries([...steps, ...(steps.includes(jobs) ? [] : [jobs])].map((one) => [one, one === 'auto' ? 'Auto' : String(one)])),
                    value: jobs,
                    onChange: (chosen) => (jobs = chosen === 'auto' ? chosen : Number(chosen)),
                }),
            ),
            range('cpuShare', 'Processors', (part) => `${(cpus * part).toFixed(1)} of ${cpus}`),
            range('memoryShare', 'Memory', (part) => `${(whole * part).toFixed(1)} of ${whole.toFixed(1)} GB`),
        ),
        h('p', { class: 'hint' }, 'When it gets hot or full, fewer jobs go for a while.'),
        footer('Save'),
    );
    open('Settings', body);

    // The dialog is there at once. Names to choose from only help, so nothing is said when they do not come.
    ask('choices').then(({ branches: all }) => branches.fill([branchesOf(all)]), () => {});
}
