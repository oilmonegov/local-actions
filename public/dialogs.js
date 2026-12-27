import { h } from './dom.js';

/* Starting a run, and the settings. Each is made anew when it opens. */

const dialog = document.querySelector('#dialog');

dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());

function open(title, form) {
    dialog.replaceChildren(
        h(
            'header',
            {},
            h('h2', { id: 'dialog-title' }, title),
            h('button', { class: 'button quiet square', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '×'),
        ),
        form,
    );
    dialog.showModal();
}

const problem = () => h('p', { class: 'problem', role: 'alert' });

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

const option = ({ type, name, value, title, note, checked }) =>
    h(
        'label',
        { class: 'option' },
        h('input', { type, name, value, checked }),
        h('span', { class: 'text' }, h('strong', {}, title), note ? h('small', {}, note) : null),
    );

export async function openStart({ ask, post, onStarted }) {
    const choices = h('div', { class: 'choices' });
    const target = h('input', {
        id: 'target',
        name: 'target',
        class: 'field mono',
        list: 'targets',
        autocomplete: 'off',
        spellcheck: 'false',
        required: true,
    });
    const targets = h('datalist', { id: 'targets' });
    let pulls = [];
    const pullOf = () => pulls.find(({ number }) => target.value.trim() === `#${number}`);

    async function fill() {
        const pull = pullOf();
        const branch = pull ? pull.branch : target.value.trim();
        const found = await ask(`choices?branch=${encodeURIComponent(branch)}`);
        pulls = found.pulls;
        targets.replaceChildren(
            ...pulls.map(({ number, title }) => h('option', { value: `#${number}` }, `Pull request: ${title}`)),
            ...found.branches.map((name) => h('option', { value: name })),
        );

        if (!target.value) {
            target.value = found.branch ?? '';
        }

        const jobs = h('div', { class: 'choices inner' });
        choices.replaceChildren(
            option({
                type: 'radio',
                name: 'file',
                value: '',
                title: 'Everything a push starts',
                note: 'Counts for the merge check on GitHub',
                checked: true,
            }),
            ...found.workflows.map(({ file, name, events, problem: broken }) =>
                option({
                    type: 'radio',
                    name: 'file',
                    value: file,
                    title: name,
                    note: broken ? `Cannot be read: ${broken}` : `${file} · ${events.join(', ')}`,
                }),
            ),
        );
        choices.onchange = ({ target: chosen }) => {
            if (chosen.name !== 'file') {
                return;
            }

            const workflow = found.workflows.find(({ file }) => file === chosen.value);
            jobs.replaceChildren(
                ...(workflow && workflow.jobs.length > 1
                    ? workflow.jobs.map(({ id, name }) =>
                          option({ type: 'checkbox', name: 'job', value: id, title: name, note: name === id ? null : id }),
                      )
                    : []),
            );
            chosen.closest('.option').after(jobs);
        };
    }

    const form = h(
        'form',
        {
            onsubmit(event) {
                event.preventDefault();
                void trying(form, async () => {
                    const data = new FormData(form);
                    const pull = pullOf();
                    const jobs = data.getAll('job');
                    const runs = await post('runs', {
                        ...(pull ? { pull: pull.number } : { branch: target.value.trim() }),
                        ...(data.get('file') ? { file: data.get('file') } : {}),
                        ...(jobs.length ? { jobs } : {}),
                    });
                    dialog.close();
                    onStarted(runs);
                });
            },
        },
        h('label', { for: 'target' }, 'Branch or pull request'),
        target,
        targets,
        h('fieldset', {}, h('legend', {}, 'What to run'), choices),
        h('p', { class: 'hint' }, 'It runs the last commit. Changes that are not committed are left out.'),
        problem(),
        h('footer', {}, h('button', { class: 'button primary', type: 'submit' }, 'Add to the queue')),
    );
    target.addEventListener('change', () => void trying(form, fill));
    open('New run', form);
    await trying(form, fill);
}

export function openSettings(machine, { post }) {
    const { budget, watch, github, cpus, docker } = machine;
    const kind = Array.isArray(watch) ? 'some' : watch === false ? 'none' : watch;
    const range = (name, title, value, tell) => {
        const shown = h('output', {}, tell(value));

        return h(
            'div',
            { class: 'range' },
            h('span', {}, title),
            shown,
            h(
                'ui-slider',
                { name, min: 10, max: 100, step: 5, 'default-value': Math.round(value * 100), onvaluechange: ({ detail }) => (shown.textContent = tell(detail.value / 100)) },
                h('ui-slider-control', {}, h('ui-slider-track', {}, h('ui-slider-indicator'), h('ui-slider-thumb', { 'aria-label': title }))),
            ),
        );
    };
    const branches = h('input', {
        name: 'branches',
        class: 'field mono',
        value: Array.isArray(watch) ? watch.join(', ') : '',
        placeholder: 'main, develop',
        'aria-label': 'These branches',
    });
    const form = h(
        'form',
        {
            onsubmit(event) {
                event.preventDefault();
                void trying(form, async () => {
                    const data = new FormData(form);
                    const chosen = data.get('watch');
                    const names = String(data.get('branches')).split(',').map((name) => name.trim()).filter(Boolean);

                    if (chosen === 'some' && !names.length) {
                        throw new Error('Name at least one branch.');
                    }

                    await post('settings', {
                        jobs: data.get('jobs') === 'auto' ? 'auto' : Number(data.get('jobs')),
                        cpuShare: Number(data.get('cpuShare')) / 100,
                        memoryShare: Number(data.get('memoryShare')) / 100,
                        watch: { all: 'all', pulls: 'pulls', none: false, some: names }[chosen],
                        ...(github ? { report: data.has('report') } : {}),
                    });
                    dialog.close();
                });
            },
        },
        h(
            'fieldset',
            { class: 'choices' },
            h('legend', {}, 'What starts checks by itself'),
            option({ type: 'radio', name: 'watch', value: 'all', title: 'The whole repository', note: 'Every branch that is pushed', checked: kind === 'all' }),
            option({
                type: 'radio',
                name: 'watch',
                value: 'pulls',
                title: 'Open pull requests',
                note: github ? 'Each new commit on one, merged into its base' : 'Needs "local-actions up --github"',
                checked: kind === 'pulls',
            }),
            option({ type: 'radio', name: 'watch', value: 'some', title: 'Only these branches', checked: kind === 'some' }),
            branches,
            option({ type: 'radio', name: 'watch', value: 'none', title: 'Nothing', note: 'Only what you start yourself', checked: kind === 'none' }),
        ),
        h(
            'fieldset',
            { class: 'budget' },
            h('legend', {}, 'Budget'),
            h(
                'label',
                { class: 'range' },
                h('span', {}, 'Jobs at once, at most'),
                h(
                    'select',
                    { name: 'jobs', class: 'field' },
                    ['auto', 1, 2, 3, 4, 6, 8, 12, 16].map((jobs) =>
                        h('option', { value: jobs, selected: jobs === budget.jobs }, jobs === 'auto' ? 'Auto' : jobs),
                    ),
                ),
            ),
            range('cpuShare', 'Processors for all jobs', budget.cpuShare, (part) => `${(cpus * part).toFixed(1)} of ${cpus}`),
            range(
                'memoryShare',
                'Memory for all jobs',
                budget.memoryShare,
                (part) => `${((docker.memoryTotal * part) / 1024 ** 3).toFixed(1)} of ${(docker.memoryTotal / 1024 ** 3).toFixed(1)} GB`,
            ),
            h('p', { class: 'hint' }, 'The budget is the most. Heat and memory of this computer can lower it for a while.'),
        ),
        github
            ? h(
                  'fieldset',
                  { class: 'choices' },
                  h('legend', {}, 'GitHub'),
                  h(
                      'label',
                      { class: 'option' },
                      h('span', { class: 'text' }, h('strong', {}, `Report runs to ${github.repository}`), h('small', {}, 'Under your name, where the whole team can read it')),
                      h('ui-switch', { name: 'report', value: 'on', 'default-checked': github.report }, h('ui-switch-thumb')),
                  ),
              )
            : null,
        problem(),
        h('footer', {}, h('button', { class: 'button primary', type: 'submit' }, 'Save')),
    );
    open('Settings', form);
}
