import { isScalar, parse, parseDocument, visit } from 'yaml';

/* What a workflow file will do, so that the screen can show every job and step before it starts. */

/** The name GitHub gives a step. */
export function stepName(step) {
    if (step.name) {
        return String(step.name);
    }

    if (step.uses) {
        const [action, version] = String(step.uses).split('@');

        return `Run ${action}${version ? `@${/^[0-9a-f]{40}$/.test(version) ? version.slice(0, 7) : version}` : ''}`;
    }

    return `Run ${String(step.run ?? '').trim().split('\n')[0]}`;
}

/** @returns {{name: string, on: Record<string, object>, jobs: object}} */
export function readWorkflow(source, path) {
    const data = parse(source);

    if (!data || typeof data !== 'object' || !data.jobs || typeof data.jobs !== 'object') {
        throw new Error('it has no jobs');
    }

    for (const [id, job] of Object.entries(data.jobs ?? {})) {
        if (!job || typeof job !== 'object') {
            throw new Error(`the job "${id}" is empty`);
        }
    }

    const { on } = data;
    const events =
        typeof on === 'string'
            ? { [on]: {} }
            : Array.isArray(on)
              ? Object.fromEntries(on.map((event) => [event, {}]))
              : Object.fromEntries(
                    Object.entries(on ?? {}).map(([event, filter]) => [
                        event,
                        filter ?? {},
                    ]),
                );

    return { name: String(data.name ?? path), on: events, jobs: data.jobs ?? {} };
}

const sorted = (value) =>
    Array.isArray(value)
        ? value.map(sorted)
        : value && typeof value === 'object'
          ? Object.fromEntries(
                Object.keys(value)
                    .sort()
                    .map((key) => [key, sorted(value[key])]),
            )
          : value;

/** One text for one combination of a matrix, whatever the order of its keys. */
export const matrixKey = (matrix) =>
    matrix && Object.keys(matrix).length ? JSON.stringify(sorted(matrix)) : '';

/** Every combination of a matrix, by GitHub's rules, or null when it is only known while running. */
export function expandMatrix(matrix) {
    if (!matrix) {
        return [null];
    }

    if (JSON.stringify(matrix).includes('${{')) {
        return null;
    }

    const { include = [], exclude = [], ...axes } = matrix;
    const names = Object.keys(axes);
    const matches = (one, part) =>
        Object.entries(part).every(
            ([key, value]) => matrixKey({ v: one[key] }) === matrixKey({ v: value }),
        );
    let combinations = names.length ? [{}] : [];

    for (const name of names) {
        combinations = combinations.flatMap((one) =>
            [axes[name]].flat().map((value) => ({ ...one, [name]: value })),
        );
    }

    combinations = combinations.filter(
        (one) => !exclude.some((part) => matches(one, part)),
    );
    const originals = combinations.map((one) => ({ ...one }));

    for (const extra of include) {
        const shared = Object.fromEntries(
            Object.entries(extra).filter(([key]) => names.includes(key)),
        );
        const fits = originals
            .map((one, index) => (matches(one, shared) ? index : -1))
            .filter((index) => index >= 0);

        if (fits.length) {
            fits.forEach((index) => Object.assign(combinations[index], extra));
        } else {
            combinations.push({ ...extra });
        }
    }

    return combinations.length ? combinations : [null];
}

function jobName(name, id, matrix) {
    if (!matrix) {
        return String(name ?? id);
    }

    if (name && String(name).includes('${{')) {
        return String(name).replace(
            /\$\{\{\s*matrix\.([\w.-]+)\s*\}\}/g,
            (all, path) =>
                path.split('.').reduce((value, key) => value?.[key], matrix) ??
                '',
        );
    }

    const values = Object.values(matrix).map((value) =>
        typeof value === 'object' ? JSON.stringify(value) : value,
    );

    return `${name ?? id} (${values.join(', ')})`;
}

/** The ports of this computer that a job's services take: two jobs with the same one cannot run together. */
const hostPorts = (services) =>
    Object.values(services ?? {})
        .flatMap((service) => service?.ports ?? [])
        .map((port) => String(port).split('/')[0].split(':'))
        .filter((parts) => parts.length > 1)
        .map((parts) => parts.at(-2));

export const stepsOf = (steps) => [
    { key: '--setup-job', name: 'Set up job' },
    ...(steps ?? []).map((step, index) => ({
        key: String(step.id ?? index),
        name: stepName(step),
        command: step.run ? String(step.run).trim() : null,
    })),
    { key: '--complete-job', name: 'Complete job' },
];

/**
 * The jobs of a workflow, one for each combination of a matrix, and those of the reusable workflows in this repository
 * that it calls.
 *
 * @param {(path: string) => object | null} readCalled reads a reusable workflow of this repository
 */
export function planJobs(workflow, readCalled = () => null, caller = null, depth = 0) {
    return Object.entries(workflow.jobs).flatMap(([jobId, job]) => {
        const combinations = expandMatrix(job.strategy?.matrix) ?? [undefined];

        return combinations.flatMap((matrix, index) => {
            const own = combinations.length > 1 ? `${jobId}.${index + 1}` : jobId;
            const name = jobName(job.name, jobId, matrix);
            const plan = {
                id: caller ? `${caller.id}.${own}` : own,
                jobId,
                name: caller ? `${caller.name} / ${name}` : name,
                caller: caller?.jobId ?? null,
                /** What act writes before the name of a job in a reusable workflow. */
                within: caller ? caller.name : null,
                matrix: matrix ?? null,
                /** True until the job itself says which combination, or which called job, it is. */
                open: matrix === undefined,
                needs: caller ? caller.needs : [job.needs ?? []].flat().map(String),
                services: Object.keys(job.services ?? {}),
                ports: hostPorts(job.services),
                runsOn: [job['runs-on'] ?? []].flat().map(String),
                steps: stepsOf(job.steps),
            };

            if (!job.uses) {
                return [plan];
            }

            const called =
                String(job.uses).startsWith('./') && depth < 4
                    ? readCalled(String(job.uses).slice(2))
                    : null;

            return called
                ? planJobs(called, readCalled, plan, depth + 1)
                : [{ ...plan, open: true, caller: jobId, within: name }];
        });
    });
}

/** The chosen jobs with all that they need. */
export function withNeeds(jobs, chosen) {
    const kept = new Set();
    const add = (id) => {
        if (jobs[id] && !kept.has(id)) {
            kept.add(id);
            [jobs[id].needs ?? []].flat().forEach(add);
        }
    };
    chosen.forEach(add);

    return [...kept];
}

/** The failed jobs with all that waited for them, which is what "Re-run failed jobs" means on GitHub. */
export function withDependents(jobs, failed) {
    const kept = new Set(failed);
    let before;

    do {
        before = kept.size;

        for (const [id, job] of Object.entries(jobs)) {
            if ([job.needs ?? []].flat().some((need) => kept.has(need))) {
                kept.add(id);
            }
        }
    } while (kept.size > before);

    return [...kept];
}

/**
 * The copy of a workflow that act is given. act names its containers after the workflow and the job alone, so the same
 * workflow in two repositories would fight over one container. A name of our own keeps them apart, and what the
 * workflow reads as github.workflow stays as it was.
 */
export function prepareWorkflow(source, { runName, name, only }) {
    const document = parseDocument(source);
    const quoted = `'${name.replaceAll("'", "''")}'`;
    const restore = (text) =>
        text.replace(/\bgithub\.workflow\b(?![\w.-])/g, () => quoted);

    // A job can be left out, though another one repeats a part of it by an alias.
    if (only) {
        visit(document, {
            Alias(_, alias) {
                const copy = alias.resolve(document).clone();
                delete copy.anchor;

                return copy;
            },
        });
    }

    visit(document, {
        Pair(_, pair) {
            if (
                isScalar(pair.key) &&
                pair.key.value === 'if' &&
                isScalar(pair.value) &&
                typeof pair.value.value === 'string' &&
                !pair.value.value.includes('${{')
            ) {
                pair.value.value = restore(pair.value.value);
            }
        },
        Scalar(_, node) {
            if (typeof node.value === 'string' && node.value.includes('${{')) {
                node.value = node.value.replace(/\$\{\{[\s\S]*?\}\}/g, restore);
            }
        },
    });

    document.set('name', runName);
    const jobs = document.toJS().jobs ?? {};

    for (const [id, job] of Object.entries(jobs)) {
        if (only && !only.includes(id)) {
            document.deleteIn(['jobs', id]);
        } else if (job.uses) {
            document.setIn(['jobs', id, 'name'], `${runName}/${job.name ?? id}`);
        }
    }

    return document.toString({ lineWidth: 0 });
}

/** The first workflow that is called this: by its path, its own name, or its file's name with or without ".yml". */
export const workflowNamed = (workflows, name) =>
    workflows.find(({ file, name: own }) => [file, own, file.split('/').at(-1), file.split('/').at(-1).replace(/\.ya?ml$/, '')].includes(name));
