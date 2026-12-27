import { matrixKey, stepsOf } from './workflow.mjs';

/*
 * One run and its states, with GitHub's own words: a job or a step is queued, in_progress or completed, and a
 * completed one has a conclusion: success, failure, cancelled or skipped. Nothing here touches Docker or the disk.
 */

const ANNOTATION = /^::(error|warning|notice)(?:\s[^:]*)?::(.*)/s;
const MOST_ANNOTATIONS = 200;

const at = (time) => Date.parse(time) || Date.now();

export function newJob(plan) {
    return {
        id: plan.id,
        jobId: plan.jobId ?? plan.id,
        name: plan.name,
        caller: plan.caller ?? null,
        within: plan.within ?? null,
        matrix: plan.matrix ?? null,
        open: plan.open ?? false,
        needs: plan.needs ?? [],
        services: plan.services ?? [],
        ports: plan.ports ?? [],
        runsOn: plan.runsOn ?? [],
        /** act's own name for it, from which it makes the names of its containers. */
        actName: null,
        /** Why it may not start yet. */
        held: null,
        peakMemory: null,
        status: 'queued',
        conclusion: null,
        startedAt: null,
        completedAt: null,
        steps: plan.steps.map(({ key, name, command }) => ({
            ...newStep(key, name),
            command: command ?? null,
        })),
    };
}

function newStep(key, name) {
    return {
        key,
        name,
        status: 'queued',
        conclusion: null,
        startedAt: null,
        completedAt: null,
        lines: 0,
    };
}

export function annotate(run, note) {
    if (run.annotations.length < MOST_ANNOTATIONS) {
        run.annotations.push(note);
    }
}

function start(thing, time) {
    if (thing.status === 'queued') {
        thing.status = 'in_progress';
        thing.startedAt = time;
    }
}

function finish(thing, conclusion, time) {
    if (thing.status === 'completed') {
        return;
    }

    thing.startedAt ??= time;
    thing.status = 'completed';
    thing.conclusion = conclusion;
    thing.completedAt = time;
}

/**
 * The job that a line of act's belongs to. A matrix, and a reusable workflow of another repository, are sometimes only
 * known now: the first one takes the place that was kept for it, and the others get one beside it.
 */
export function findJob(run, entry) {
    const name = entry.job?.trimEnd() ?? null;
    const known = name && run.jobs.find(({ actName }) => actName === name);

    if (known) {
        return known;
    }

    // Our copy of the workflow puts its own name before each job, and act the calling job before a called one.
    const rest = name && run.actName && name.startsWith(`${run.actName}/`) ? name.slice(run.actName.length + 1) : name;
    const isWithin = ({ within }) =>
        Boolean(within && rest?.startsWith(`${within.split(' / ').at(-1)}/`));
    const isCalled = run.jobs.some(isWithin);
    const key = matrixKey(entry.matrix);
    const alike = run.jobs.filter(
        (job) =>
            job.jobId === entry.jobID && (isCalled ? isWithin(job) : !job.caller),
    );
    let job = alike.find((one) => !one.open && matrixKey(one.matrix) === key);

    // Not everything says its matrix, and then the only one there is will do.
    job ??= alike.length === 1 && !alike[0].open && !key ? alike[0] : undefined;

    if (!job && entry.jobID) {
        const place = run.jobs.find(
            (one) =>
                one.open &&
                one.status === 'queued' &&
                (one.jobId === entry.jobID || (isCalled && isWithin(one))),
        );
        const model = place ?? alike.at(-1);

        if (!model) {
            return null;
        }

        job = place ?? newJob({ ...model, id: nextId(run, model), steps: stepsOf([]) });

        if (!place) {
            run.jobs.splice(run.jobs.indexOf(model) + 1, 0, job);
        }

        if (isCalled && model.jobId !== entry.jobID) {
            job.name = `${job.within} / ${name.split('/').at(-1)}`;
            job.jobId = entry.jobID;
        } else if (key) {
            const base = model.name.replace(/ \([^)]*\)$/, '').replace(/\s*\$\{\{.*?\}\}/g, '');
            job.name = `${base} (${Object.values(entry.matrix).join(', ')})`;
        }

        job.matrix = entry.matrix ?? null;
        job.open = false;
    }

    if (job && name) {
        job.actName = name;
    }

    return job ?? null;
}

function nextId(run, { id }) {
    const base = id.replace(/\.\d+$/, '');
    let number = 2;

    while (run.jobs.some((job) => job.id === `${base}.${number}`)) {
        number++;
    }

    return `${base}.${number}`;
}

/** act names what follows a job "Post", which GitHub shows as a step of its own before "Complete job". */
function findStep(job, entry) {
    const [key] = entry.stepID ?? entry.stepid ?? [];

    if (key === undefined) {
        return job.steps.find(({ status }) => status === 'in_progress');
    }

    const main = job.steps.find((step) => step.key === key);

    if (entry.stage !== 'Post') {
        if (main) {
            return main;
        }

        // A job that we could not read beforehand tells its steps one by one.
        const step = newStep(key, `Run ${entry.step ?? key}`);
        job.steps.splice(job.steps.length - 1, 0, step);

        return step;
    }

    const postKey = `post-${key}`;
    const known = job.steps.find((step) => step.key === postKey);

    if (known) {
        return known;
    }

    const step = newStep(postKey, `Post ${main?.name ?? entry.step}`);
    job.steps.splice(job.steps.length - 1, 0, step);

    return step;
}

/**
 * Takes one line that act wrote, and changes the run by it.
 *
 * @returns {{job: object, step: object, text: string} | null} what to add to a step's log
 */
export function applyEntry(run, entry) {
    const time = at(entry.time);
    const message = entry.msg?.trim() ?? '';

    // act looks at a job's condition before it starts it.
    if (message.startsWith('Skipping job ')) {
        const own = findJob(run, entry);
        const called = run.jobs.filter(({ caller }) => caller && caller === entry.jobID);
        (own ? [own] : called).forEach((job) => finishJob(job, 'skipped', time));

        return null;
    }

    const job = findJob(run, entry);

    if (!job) {
        return null;
    }

    if (message.includes('Skipping unsupported platform')) {
        annotate(run, {
            level: 'warning',
            message: 'Not checked: this job needs a macOS or Windows machine, and only Linux runs here.',
            job: job.id,
        });
        finishJob(job, 'skipped', time);
        job.unsupported = true;

        return null;
    }

    if (entry.jobResult) {
        finishJob(job, endOf(run, entry.jobResult), time);

        return null;
    }

    start(job, time);

    // Fetching the actions happens before the first step, and GitHub counts it as setting up.
    const step = entry.stage === 'Pre' ? job.steps[0] : findStep(job, entry);

    if (!step) {
        return null;
    }

    // act closes "Set up job" before it fetches the actions, so a late line does not open it again.
    start(step, time);

    if (entry.stepResult && entry.stage !== 'Pre') {
        finish(step, endOf(run, entry.stepResult), time);

        return null;
    }

    if (isActsOwn(entry, step)) {
        return null;
    }

    // act decorates the marks for groups, errors and notices. Their own form is in "raw".
    const text = String(entry.raw ?? entry.msg ?? '').replace(/\r?\n$/, '');
    const annotation = ANNOTATION.exec(text);

    if (annotation) {
        annotate(run, {
            level: annotation[1],
            message: annotation[2].trim(),
            job: job.id,
        });
    }

    return { job, step, text };
}

/** act calls whatever it had to stop a failure. */
const endOf = (run, result) =>
    run.cancelling && result === 'failure' ? 'cancelled' : result;

/** How act drives Docker is of use while setting up, and noise in a step. */
function isActsOwn(entry, step) {
    if (entry.raw_output || ['error', 'warning'].includes(entry.level)) {
        return false;
    }

    return entry.raw?.startsWith('::')
        ? entry.raw.startsWith('::add-mask::')
        : step.key !== '--setup-job' && step.key !== '--complete-job';
}

export function finishJob(job, conclusion, time = Date.now()) {
    for (const step of job.steps) {
        if (step.status === 'in_progress') {
            finish(step, conclusion, time);
        }

        if (step.status === 'queued') {
            finish(step, 'skipped', time);
        }
    }

    job.held = null;
    finish(job, conclusion, time);
}

/**
 * Closes a run once its program has ended. A job that never started was skipped, unless the run was cancelled or
 * the program broke: then nobody may take it for a pass.
 */
export function finishRun(run, { cancelled = false, exitCode = 0 } = {}, time = Date.now()) {
    const someFailed = run.jobs.some(({ conclusion }) => conclusion === 'failure');

    for (const job of run.jobs) {
        if (job.status === 'completed') {
            continue;
        }

        // act answers 1 when a job failed, and what waited for that job was then skipped.
        const neverRan = job.status === 'queued' && (exitCode === 0 || (exitCode === 1 && someFailed));
        finishJob(job, cancelled ? 'cancelled' : neverRan ? 'skipped' : 'failure', time);
    }

    finish(run, conclusionOf(run, { cancelled, exitCode }), time);
}

function conclusionOf(run, { cancelled, exitCode }) {
    const conclusions = run.jobs.map(({ conclusion }) => conclusion);

    if (cancelled) {
        return 'cancelled';
    }

    if (exitCode !== 0 || conclusions.includes('failure')) {
        return 'failure';
    }

    // Every job skipped is not a pass: nothing was checked.
    return conclusions.includes('success') ? 'success' : 'skipped';
}

const middle = (all) => {
    const last = all.slice(0, 5).sort((one, other) => one - other);

    return last[Math.floor(last.length / 2)];
};

/** The usual time of each job in milliseconds: the middle one of its last passes. */
export function typicalTimes(runs, workflow) {
    const times = {};

    for (const run of runs) {
        if (run.workflow !== workflow) {
            continue;
        }

        for (const job of run.jobs) {
            if (job.conclusion === 'success') {
                (times[job.id] ??= []).push(job.completedAt - job.startedAt);
            }
        }
    }

    return Object.fromEntries(
        Object.entries(times).map(([id, all]) => [id, middle(all)]),
    );
}

/** The most memory a job took in its last runs, or null when it has not run here. */
export function usualMemory(runs, workflow, jobId) {
    const peaks = runs
        .filter((run) => run.workflow === workflow)
        .flatMap((run) => run.jobs)
        .filter((job) => job.jobId === jobId && job.peakMemory)
        .slice(0, 5)
        .map(({ peakMemory }) => peakMemory);

    return peaks.length ? Math.max(...peaks) : null;
}

/** A run in which nothing was looked at, because every job wants a machine that is not here. Nobody may take it for a pass. */
export const isUnchecked = (run) =>
    run.conclusion === 'skipped' && run.jobs.some(({ unsupported }) => unsupported);
