import { openSettings, openStart } from './dialogs.js';
import { h, morphChildren } from './dom.js';
import { readColours, readLine } from './log.js';
import { jobPage, runPage } from './run.js';
import { runsPage } from './runs.js';
import { verdict } from './say.js';
import { EXAMPLE_LASTS, exampleAt, statesPage } from './states.js';

const main = document.querySelector('#main');
const top = document.querySelector('.top');
/** The last answers about the computer, for the lines that show how it went. */
const samples = [];
const said = document.querySelector('#said');
const runs = new Map();
/** Runs that were opened, with all their steps. */
const full = new Map();
/** The last line of what runs now, and the end of what failed. */
const lastLines = new Map();
const tails = new Map();
/** What is drawn of each open step: how many lines, and the group that is open. */
const logs = new WeakMap();
let machine = null;
let filter = 'all';
let search = '';
let exampleStart = Date.now();
let followed = null;
let isLoaded = false;

async function ask(path, options) {
    const response = await fetch(`api/${path}`, {
        ...options,
        headers: { 'X-Local-Actions': '1', 'Content-Type': 'application/json' },
    });
    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message);
    }

    return data;
}

const post = (path, data = {}) => ask(path, { method: 'POST', body: JSON.stringify(data) });

/** For buttons: what went wrong is said, on the screen and aloud. */
const doing = (task) => task().catch((error) => say(error.message));

let hiding;

function say(text) {
    said.textContent = text;
    said.classList.remove('unseen');
    clearTimeout(hiding);
    hiding = setTimeout(() => said.classList.add('unseen'), 6_000);
}

function route() {
    const [, page, number, , job] = location.hash.split('/');

    return { page: page || 'runs', number: Number(number) || null, job: job && decodeURIComponent(job) };
}

const actions = {
    onCancel: (run) => doing(() => post(`runs/${run.number}/cancel`)),
    onFirst: (run) => doing(() => post(`runs/${run.number}/first`)),
    onReport: (run) => doing(() => post(`runs/${run.number}/report`)),
    onRerun: (run, failedOnly) =>
        doing(async () => {
            const { number } = await post(`runs/${run.number}/rerun`, { failedOnly });
            location.hash = `#/runs/${number}`;
        }),
    onPause: () => doing(() => post('settings', { paused: !machine?.paused })),
    onCopy: (text, done) =>
        doing(async () => {
            await navigator.clipboard.writeText(text);
            say(done);
        }),
    onBudget: (jobs) => doing(() => post('settings', { jobs })),
    onToggle: ({ target }) => target.open && fillLog(route().number, route().job, target),
    onFilter(name) {
        filter = name;
        draw();
    },
    onSearch({ target }) {
        search = target.value;
        draw();
    },
};

function empty(text) {
    return h('div', { class: 'page', 'data-key': 'empty' }, h('p', { class: 'none' }, text));
}

function view() {
    const { page, number, job: id } = route();
    // Without the space on both sides.
    const width = main.clientWidth - 80;

    if (page === 'states') {
        return statesPage(exampleAt(exampleStart), width, () => {
            exampleStart = Date.now();
            draw();
        });
    }

    if (!isLoaded) {
        return empty('Loading');
    }

    if (!number) {
        return runsPage({
            runs: [...runs.values()].sort((one, other) => other.number - one.number),
            machine,
            samples,
            lastLines,
            filter,
            search,
            actions,
        });
    }

    if (!runs.has(number)) {
        return empty('This run is not here any more. Only the last ones are kept.');
    }

    const run = full.get(number);

    if (!run) {
        void load(number);

        return empty('Loading');
    }

    const job = run.jobs.find((one) => one.id === id);

    if (!job) {
        void loadTail(run);
    }

    return job
        ? jobPage({ run, job, machine, actions })
        : runPage({ run, machine, tails, width, actions });
}

async function load(number) {
    full.set(number, await ask(`runs/${number}`));
    draw();
}

async function loadTail(run) {
    const job = run.jobs.find(({ conclusion }) => conclusion === 'failure');
    const step = job?.steps.find(({ conclusion }) => conclusion === 'failure');
    const key = `${run.number}/${job?.id}/${step?.key}`;

    if (!step || tails.has(key)) {
        return;
    }

    tails.set(key, null);
    const query = new URLSearchParams({ job: job.id, step: step.key, limit: 24 });
    const { lines } = await ask(`runs/${run.number}/log?${query}`);
    tails.set(key, lines);
    draw();
}

function draw() {
    morphChildren(main, [view()]);
    colourFrame();
    followRunningStep();
    const { page, number } = route();
    const run = runs.get(number);
    const active = [...runs.values()].filter(({ status }) => status === 'in_progress').length;
    document.title = run
        ? `${verdict(run)}: ${run.title}`
        : `${active ? `${active} running · ` : ''}${machine?.repo ?? 'Local Actions'}`;
    document
        .querySelectorAll('[data-page]')
        .forEach((link) =>
            link.dataset.page === page ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current'),
        );
}

const tab = document.querySelector('link[rel=icon]');
const theme = document.querySelector('meta[name=theme-color]');

/** The bar at the top, the picture in the browser's tab and the frame of a phone take the colour of the page too. */
function colourFrame() {
    const field = main.querySelector('[data-field]')?.dataset.field ?? 'none';

    if (top.dataset.field === field) {
        return;
    }

    top.dataset.field = field;
    const style = getComputedStyle(top);
    const [ground, mark] = ['--field', '--on'].map((name) => style.getPropertyValue(name).trim());
    theme.content = getComputedStyle(document.body).backgroundColor;

    if (field === 'none') {
        tab.href = 'icon.svg';

        return;
    }

    theme.content = ground;
    tab.href = `data:image/svg+xml,${encodeURIComponent(tabIcon(field, ground, mark))}`;
}

const signs = {
    success: '<path d="m9 17 5 5 10-11"/>',
    failure: '<path d="m10 10 12 12M22 10 10 22"/>',
    in_progress: '<path d="M16 7a9 9 0 1 1-9 9"/>',
    held: '<path d="M12 10v12M20 10v12"/>',
};

const tabIcon = (field, ground, mark) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${ground}"/><g fill="none" stroke="${mark}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${signs[field] ?? '<path d="M10 16h12"/>'}</g></svg>`;

/** In a job that passed, the step that took longest is the one to look at. */
const longest = (steps) =>
    steps
        .filter(({ lines, conclusion }) => lines > 0 && conclusion === 'success')
        .sort((one, other) => other.completedAt - other.startedAt - (one.completedAt - one.startedAt))[0];

/** Opens the step that is running, and the one that failed, unless the reader is looking at another. */
function followRunningStep() {
    const { number, job: id } = route();
    const job = full.get(number)?.jobs.find((one) => one.id === id);
    const step =
        job?.steps.find(({ status }) => status === 'in_progress') ??
        job?.steps.find(({ conclusion }) => conclusion === 'failure') ??
        (job?.status === 'completed' ? longest(job.steps) : undefined);
    const mark = step && `${number}/${id}/${step.key}`;

    if (!step || mark === followed) {
        return;
    }

    const elements = [...main.querySelectorAll('details[data-step]')];
    const before = elements.find(({ dataset }) => followed === `${number}/${id}/${dataset.step}`);
    const element = elements.find(({ dataset }) => dataset.step === step.key);

    if (before) {
        before.open = false;
    }

    followed = mark;

    if (element) {
        element.open = true;
    }
}

async function fillLog(number, jobId, details) {
    const box = details.querySelector('.log');

    if (logs.has(box)) {
        return;
    }

    const step = full
        .get(number)
        ?.jobs.find(({ id }) => id === jobId)
        ?.steps.find(({ key }) => key === details.dataset.step);
    const drawn = { count: 0, group: null, waiting: [] };
    logs.set(box, drawn);

    if (step?.command) {
        box.append(
            h(
                'details',
                { class: 'group' },
                h('summary', {}, `Run ${step.command.split('\n')[0]}`),
                h('pre', {}, step.command),
            ),
        );
    }

    const query = new URLSearchParams({ job: jobId, step: details.dataset.step });
    const { from, lines } = await ask(`runs/${number}/log?${query}`);
    const { waiting } = drawn;
    drawn.waiting = null;
    drawn.count = from;

    if (from > 0) {
        const button = h('button', { class: 'button small', type: 'button' }, `Show the ${from.toLocaleString('en')} lines before`);
        button.onclick = async () => {
            button.disabled = true;
            const before = await ask(`runs/${number}/log?${query}&from=0&limit=${from}`);
            button.replaceWith(drawLines({ count: 0, group: null }, before.lines));
        };
        box.append(button);
    }

    addLines(box, from, lines);
    waiting.forEach(({ from: place, lines: late }) => addLines(box, place, late));
    box.scrollTop = box.scrollHeight;

    if (!lines.length && !step?.command && step?.status === 'completed') {
        box.append(h('p', { class: 'none' }, 'This step wrote nothing.'));
    }
}

/** Lines can arrive twice, from the database and from the live stream. "from" says where they belong. */
function addLines(box, from, lines) {
    const drawn = logs.get(box);

    if (drawn.waiting) {
        drawn.waiting.push({ from, lines });

        return;
    }

    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.append(drawLines(drawn, lines.slice(Math.max(0, drawn.count - from))));

    if (atEnd) {
        box.scrollTop = box.scrollHeight;
    }
}

function drawLines(drawn, lines) {
    const parts = document.createDocumentFragment();

    for (const { time, text } of lines) {
        drawn.count++;
        const line = readLine(text);

        if (line.kind === 'endgroup') {
            drawn.group = null;
        } else if (line.kind === 'group') {
            drawn.group = h('details', { class: 'group' }, h('summary', {}, line.text));
            parts.append(drawn.group);
        } else {
            (drawn.group ?? parts).append(
                h(
                    'div',
                    { class: `line is-${line.kind}`, title: new Date(time).toLocaleTimeString() },
                    h('span', { class: 'at' }, drawn.count),
                    h(
                        'span',
                        {},
                        readColours(line.text).map(({ text: part, classes }) =>
                            classes ? h('span', { class: classes }, part) : part,
                        ),
                    ),
                ),
            );
        }
    }

    return parts;
}

function keep(run) {
    const before = runs.get(run.number);
    runs.set(run.number, run);
    full.set(run.number, run);

    if (before && before.status !== 'completed' && run.status === 'completed') {
        said.textContent = `${verdict(run)}: ${run.title}`;
    }
}

function setMachine(next) {
    machine = next;
    samples.push(next);
    samples.splice(0, samples.length - 90);
    document.querySelector('#repo').textContent = next.repo;
}

function listen() {
    const stream = new EventSource('api/events');
    const offline = document.querySelector('#offline');

    stream.onopen = async () => {
        // Whatever changed while we were away. Open logs are read again from their start.
        const [list, about] = await Promise.all([ask('runs'), ask('machine')]);
        offline.hidden = true;
        runs.clear();
        full.clear();
        tails.clear();
        list.forEach((run) => runs.set(run.number, run));
        samples.splice(0, samples.length, ...(about.history ?? []));
        setMachine(about);
        isLoaded = true;

        for (const { number, status } of list) {
            if (status === 'in_progress') {
                void load(number).then(() => runs.set(number, full.get(number)));
            }
        }

        main.querySelectorAll('details[data-step] > .log').forEach((box) => {
            box.replaceChildren();
            logs.delete(box);

            if (box.parentElement.open) {
                void fillLog(route().number, route().job, box.parentElement);
            }
        });
        draw();
    };
    stream.onerror = () => (offline.hidden = false);
    stream.addEventListener('run', ({ data }) => {
        keep(JSON.parse(data));
        draw();
    });
    stream.addEventListener('machine', ({ data }) => {
        setMachine(JSON.parse(data));
        draw();
    });
    stream.addEventListener('log', ({ data }) => {
        const { run, job, step, from, lines } = JSON.parse(data);
        const now = route();
        const last = lines.findLast(({ text }) => text.trim() && !text.startsWith('::'));

        if (last) {
            lastLines.set(run, readColours(last.text).map(({ text }) => text).join('').trim());
        }

        const box =
            now.number === run && now.job === job
                ? main.querySelector(`details[data-step="${CSS.escape(step)}"] > .log`)
                : null;

        if (box && logs.has(box)) {
            addLines(box, from, lines);
        }
    });
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');

window.addEventListener('hashchange', () => {
    followed = null;
    const go = () => {
        draw();
        main.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    };

    if (document.startViewTransition && !calm.matches) {
        document.startViewTransition(go);
    } else {
        go();
    }
});
window.addEventListener('resize', () => draw());

// Light or dark as the computer is, until the reader chooses.
const root = document.documentElement;
const themeButton = document.querySelector('#theme');
const dark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : dark.matches);

function remembered(value) {
    try {
        return value ? localStorage.setItem('theme', value) : localStorage.getItem('theme');
    } catch {
        return null;
    }
}

function drawTheme() {
    themeButton.replaceChildren(
        h(
            'svg',
            { viewBox: '0 0 16 16', width: 16, height: 16, class: 'glyph', 'aria-hidden': 'true' },
            isDark()
                ? h('path', { d: 'M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z' })
                : [
                      h('circle', { cx: 8, cy: 8, r: 2.8 }),
                      h('path', { d: 'M8 1.6v1.2M8 13.2v1.2M1.6 8h1.2M13.2 8h1.2M3.5 3.5l.8.8M11.7 11.7l.8.8M3.5 12.5l.8-.8M11.7 4.3l.8-.8' }),
                  ],
        ),
    );
}

if (remembered()) {
    root.dataset.theme = remembered();
}

drawTheme();
dark.addEventListener('change', drawTheme);
themeButton.onclick = () => {
    root.dataset.theme = isDark() ? 'light' : 'dark';
    remembered(root.dataset.theme);
    drawTheme();
};
document.querySelector('#start').onclick = () =>
    doing(() =>
        openStart({
            ask,
            post,
            onStarted: ([run]) => (location.hash = `#/runs/${run.number}`),
        }),
    );
document.querySelector('#settings').onclick = () => machine && openSettings(machine, { post });

listen();
draw();

// Clocks and bars move on between two messages.
setInterval(() => {
    const isMoving = [...runs.values()].some(({ status }) => status !== 'completed');

    if (isMoving || (route().page === 'states' && Date.now() - exampleStart < EXAMPLE_LASTS)) {
        draw();
    }
}, 500);
