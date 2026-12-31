import { dock, fieldOf } from './band.js';
import { addLines, forget, isKnown, lookAgain, openLog, scrollerOf, toEnd } from './console.js';
import { openSettings, openStart } from './dialogs.js';
import { h, morphChildren } from './dom.js';
import { plainOf } from './blocks.js';
import { createToaster } from './ui/ui.js';
import { jobPage, runPage } from './run.js';
import { runsPage } from './runs.js';
import { inLine, verdict } from './say.js';
import { EXAMPLE_LASTS, exampleAt, statesPage } from './states.js';

const main = document.querySelector('#main');
const top = document.querySelector('.top');
/** The last answers about the computer, for the lines that show how it went. */
const samples = [];
const said = document.querySelector('#said');
const queued = document.querySelector('#queued');
const dockBar = document.querySelector('#dock');
const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const runs = new Map();
/** Runs that were opened, with all their steps. */
const full = new Map();
/** The last line of what runs now, and the end of what failed. */
const lastLines = new Map();
const tails = new Map();
let machine = null;
let filter = 'all';
let search = '';
let exampleStart = Date.now();
let followed = null;
let isLoaded = false;
/** How logs are shown: read into parts or as they were written, and the word to find. */
const look = { raw: remembered('log') === 'raw', find: '' };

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
const doing = (task) => task().catch((error) => toast.error(error.message));

const toast = createToaster();
document.querySelector('ui-toast-region').toaster = toast;

const say = (text) => toast(text);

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
    onBudget: (given) => doing(() => post('settings', given)),
    onSettings: () => document.querySelector('#settings').click(),
    onToggle: ({ target }) => target.open && fillLog(target),
    onFind({ target }) {
        look.find = target.value.trim();
        openBoxes().forEach((box) => lookAgain(box, { ...look }));
    },
    onRaw(raw) {
        look.raw = raw;
        remembered('log', raw ? 'raw' : 'read');
        openBoxes().forEach((box) => lookAgain(box, { ...look }));
        draw();
    },
    onStep(key) {
        const step = main.querySelector(`details[data-step="${CSS.escape(key)}"]`);
        step.open = true;
        step.scrollIntoView({ block: 'start', behavior: calm.matches ? 'auto' : 'smooth' });
    },
    onCopyLog() {
        const job = full.get(route().number)?.jobs.find(({ id }) => id === route().job);

        return doing(async () => {
            const texts = await Promise.all(
                job.steps.filter(({ startedAt }) => startedAt).map(async (step) => {
                    const { from, lines } = await ask(`${addressOf(step.key)}&limit=50000`);

                    return [`## ${step.name}`, from ? `(${from} lines before this are left out)` : null, ...lines.map(({ text }) => plainOf(text))].filter((text) => text !== null).join('\n');
                }),
            );
            await navigator.clipboard.writeText(texts.join('\n\n'));
            say('Copied the whole log of this job.');
        });
    },
    onPane: ({ target }) => foldBy(target),
    onNewest() {
        const box = openBoxes().at(-1);

        if (box) {
            toEnd(scrollerOf(box));
        }
    },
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
    // Without the space on both sides, and that inside the map.
    const width = main.clientWidth - 2 * (parseFloat(getComputedStyle(probe).paddingLeft) || 0) - 2 * MAP;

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
            width,
            // What the column at the side takes, where there is one.
            beside: main.querySelector('.beside')?.offsetWidth < width ? main.querySelector('.beside').offsetWidth : 0,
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
        ? jobPage({ run, job, machine, look, actions })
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
    const query = new URLSearchParams({ job: job.id, step: step.key, limit: 40 });
    const { lines } = await ask(`runs/${run.number}/log?${query}`);
    tails.set(key, lines);
    draw();
}

function draw() {
    morphChildren(main, [view()]);
    colourFrame();
    drawDock();
    dockByPage();
    followRunningStep();
    const waiting = inLine([...runs.values()]).length;
    queued.textContent = `${waiting} queued`;
    queued.hidden = !waiting;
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

/** Colours are computed by the style sheet, so they are read from something that has them. */
const probe = h('i', { class: 'probe', 'aria-hidden': 'true' });
top.append(probe);
let framed = null;

/** The bar at the top, the picture in the browser's tab and the frame of a phone take the colour of the page too. */
function colourFrame() {
    const field = main.querySelector('[data-field]')?.dataset.field ?? 'none';
    const now = `${field} ${isDark()}`;

    if (framed === now) {
        return;
    }

    framed = now;
    top.dataset.field = field;
    const { backgroundColor, color, borderTopColor } = getComputedStyle(probe);
    theme.content = backgroundColor;
    tab.href = field === 'none' ? 'icon.svg' : `data:image/svg+xml,${encodeURIComponent(tabIcon(field, color, borderTopColor))}`;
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

const openBoxes = () => [...main.querySelectorAll('details[data-step][open] > .log')];

const addressOf = (key) => `runs/${route().number}/log?${new URLSearchParams({ job: route().job, step: key })}`;

function fillLog(details) {
    const { number, job: id } = route();
    const step = full
        .get(number)
        ?.jobs.find((job) => job.id === id)
        ?.steps.find(({ key }) => key === details.dataset.step);
    const box = details.querySelector('.log');

    if (step && !isKnown(box)) {
        void doing(() => openLog(box, { ask, address: addressOf(step.key), step, look: { ...look }, onCopy: actions.onCopy }));
    }
}

const BAR = 56;
const MAP = 20;

/** On the page of a job the log has the screen: reading on in it folds the summary into the bar at the top. */
function foldBy(pane) {
    const isOurs = Math.abs(pane.scrollTop - Number(pane.dataset.ours ?? -9)) < 3;
    const docked = 'docked' in root.dataset;
    const band = main.querySelector('.band');
    pane.parentElement.toggleAttribute('data-behind', pane.scrollHeight - pane.scrollTop - pane.clientHeight > 80);

    if (docked && pane.scrollTop < 4) {
        setDocked(false);
        glideTo(0);
    } else if (!docked && !isOurs && pane.scrollTop > 40 && pane.scrollHeight - pane.clientHeight > band.offsetHeight + 80) {
        setDocked(true);
        glideTo(1);
    }
}

/* How far the bar has shrunk: 0 is whole, 1 is small. It glides to its goal, so that a coarse wheel looks even too. */
let fold = 0;
let goal = 0;
let gliding = null;
let resting = null;
let wanted = null;

function glideTo(next) {
    goal = next;

    if (calm.matches) {
        cancelAnimationFrame(gliding);
        gliding = null;
        showFold(Math.round(goal));
    } else if (gliding === null && goal !== fold) {
        let before = performance.now();
        const step = (now) => {
            // After a slow frame it goes on from where it was, and does not skip ahead.
            const left = (goal - fold) * Math.exp(-Math.min(32, Math.max(0, now - before)) / 60);
            before = now;
            showFold(Math.abs(left) < 0.002 ? goal : goal - left);
            gliding = fold === goal ? null : requestAnimationFrame(step);
        };
        gliding = requestAnimationFrame(step);
    }
}

function showFold(now) {
    fold = now;
    top.style.setProperty('--fold', fold.toFixed(4));
    top.toggleAttribute('data-small', fold > 0.5);
    dockBar.inert = fold <= 0.5;
}

/** The page of a job gets its new layout at once, and glides from where it was: a long log is laid out only once. */
function setDocked(isDocked) {
    if (isDocked === 'docked' in root.dataset) {
        return;
    }

    const moving = calm.matches ? [] : [...main.querySelectorAll('.fill > .split, .fill > .band > header')].filter(() => matchMedia('(min-width: 1081px)').matches);
    const before = moving.map((element) => element.getBoundingClientRect().top);
    moving.forEach((element) => element.getAnimations().filter(({ id }) => id === 'fold').forEach((one) => one.cancel()));
    root.toggleAttribute('data-docked', isDocked);
    moving.forEach((element, index) => {
        const way = before[index] - element.getBoundingClientRect().top;
        const glide = element.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], { id: 'fold', fill: 'backwards', duration: 420, easing: 'cubic-bezier(0.3, 0.1, 0.2, 1)' });
        // The new layout is drawn first, and only then it moves.
        glide.pause();
        requestAnimationFrame(() => requestAnimationFrame(() => glide.playState === 'paused' && glide.play()));
    });
}

/** How many pixels of scrolling the bar takes to shrink. */
const REACH = 110;

/** Elsewhere the page scrolls, and the bar takes over from the headline as that goes behind it. */
function dockByPage() {
    const header = route().page === 'states' ? null : main.querySelector('.band:not(.first) > header');
    top.classList.toggle('loose', !header);
    top.style.setProperty('--lift', Math.min(1, Math.max(0, window.scrollY / 60)).toFixed(3));
    const pane = main.querySelector('.fill .pane');

    if (pane && getComputedStyle(pane).overflowY === 'auto') {
        glideTo(Number('docked' in root.dataset));

        return;
    }

    const part = header ? Math.min(1, Math.max(0, 1 - (header.getBoundingClientRect().bottom - BAR - 12) / REACH)) : 0;
    setDocked(part > 0.5);

    if (part !== wanted) {
        wanted = part;
        glideTo(part);
        // It never rests half way.
        clearTimeout(resting);
        resting = setTimeout(() => glideTo(Math.round(part)), 140);
    }
}

dockBar.onclick = () => {
    const behavior = calm.matches ? 'auto' : 'smooth';
    main.querySelector('.fill .pane')?.scrollTo({ top: 0, behavior });
    window.scrollTo({ top: 0, behavior });
};

function drawDock() {
    const { page, number } = route();
    const run = number
        ? runs.get(number)
        : page === 'runs'
          ? ([...runs.values()].filter(({ status }) => status === 'in_progress').sort((one, other) => other.number - one.number)[0] ??
            [...runs.values()].filter(({ status }) => status === 'completed').sort((one, other) => other.number - one.number)[0])
          : null;

    if (run) {
        morphChildren(dockBar, dock(run));
        dockBar.dataset.state = fieldOf(run);
    }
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
            forget(box);
        });
        draw();
        openBoxes().forEach((box) => fillLog(box.parentElement));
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
            lastLines.set(run, plainOf(last.text).trim());
        }

        const box =
            now.number === run && now.job === job
                ? main.querySelector(`details[data-step="${CSS.escape(step)}"] > .log`)
                : null;

        if (box) {
            addLines(box, { from, lines });
        }
    });
}

window.addEventListener('hashchange', () => {
    followed = null;
    look.find = '';
    const go = () => {
        draw();
        setDocked(false);
        wanted = null;
        glideTo(0);
        main.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    };

    if (document.startViewTransition && !calm.matches) {
        document.startViewTransition(go);
    } else {
        go();
    }
});
window.addEventListener('resize', () => {
    draw();
    dockByPage();
});
window.addEventListener('scroll', dockByPage, { passive: true });

// Light or dark as the computer is, until the reader chooses.
const themeButton = document.querySelector('#theme');
const dark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : dark.matches);

function remembered(name, value) {
    try {
        return value ? localStorage.setItem(name, value) : localStorage.getItem(name);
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

if (remembered('theme')) {
    root.dataset.theme = remembered('theme');
}

drawTheme();
dark.addEventListener('change', () => {
    drawTheme();
    colourFrame();
});
themeButton.onclick = () => {
    root.dataset.theme = isDark() ? 'light' : 'dark';
    remembered('theme', root.dataset.theme);
    drawTheme();
    colourFrame();
};
document.querySelector('#start').onclick = () =>
    doing(() =>
        openStart({
            ask,
            post,
            onStarted: ([run]) => (location.hash = `#/runs/${run.number}`),
        }),
    );
document.querySelector('#settings').onclick = () => machine && openSettings(machine, { ask, post });

listen();
draw();

// Clocks and bars move on between two messages.
setInterval(() => {
    const isMoving = [...runs.values()].some(({ status }) => status !== 'completed');

    // Before the first run, the first page plays the example over and over.
    const isEmpty = isLoaded && !runs.size && !calm.matches;

    if (isMoving || isEmpty || (route().page === 'states' && Date.now() - exampleStart < EXAMPLE_LASTS)) {
        draw();
    }
}, 500);
