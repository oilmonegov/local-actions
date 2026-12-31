import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isJobs, isShare, isWatch } from './config.mjs';

/* What the screen and the command can ask. */

const publicFolder = fileURLToPath(new URL('../public', import.meta.url));
const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
};
const security = {
    'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
};

class Refused extends Error {
    constructor(message, status = 422) {
        super(message);
        this.status = status;
    }
}

function json(response, data, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json', ...security });
    response.end(JSON.stringify(data));
}

function sendFile(response, folder, name) {
    const path = normalize(join(folder, name));

    if (!path.startsWith(`${folder}/`) || !existsSync(path) || !statSync(path).isFile()) {
        throw new Refused('Not found', 404);
    }

    response.writeHead(200, {
        'Content-Type': types[extname(path)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ...security,
    });
    createReadStream(path).pipe(response);
}

async function bodyOf(request) {
    let body = '';

    for await (const part of request) {
        body += part;

        if (body.length > 10_000) {
            throw new Refused('Too long', 413);
        }
    }

    const data = body ? JSON.parse(body) : {};

    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        throw new Refused('Send an object.');
    }

    return data;
}

/**
 * Only this computer's own screen and command may ask. Another website open in the same browser could otherwise start
 * a run: it cannot add this header, and a name of its own that points here is refused.
 */
export function isAllowed({ method, headers }) {
    const host = (headers.host ?? '').replace(/:\d+$/, '');

    return (
        ['localhost', '127.0.0.1'].includes(host) &&
        (method === 'GET' || headers['x-local-actions'] === '1')
    );
}

/** A name that git accepts for a branch, and that no command takes for an option. */
export const isBranch = (name) =>
    typeof name === 'string' &&
    name.length < 250 &&
    // eslint-disable-next-line no-control-regex
    !/^[-/.]|\.\.|@\{|[\s~^:?*[\\\u0000-\u001f\u007f]|\/$|\.lock$/.test(name) &&
    name !== '';

function pullNumber(number) {
    if (!(Number.isInteger(number) && number > 0)) {
        throw new Refused('Name a pull request by its number.');
    }

    return number;
}

/** For lists: everything but the steps, which only an opened run needs. */
const brief = ({ jobs, ...run }) => ({ ...run, jobs: jobs.map(({ steps, ...job }) => job) });

const settings = {
    jobs: isJobs,
    cpuShare: isShare,
    memoryShare: isShare,
    watch: isWatch,
    paused: (value) => typeof value === 'boolean',
    report: (value) => typeof value === 'boolean',
};

export function createApp({ runner, store, governor, reporter, about }) {
    const watchers = new Set();
    /** With its addresses on GitHub, which are worked out each time and never saved. */
    const linked = (run) => {
        const web = runner.remote?.web;

        return web ? { ...run, commitUrl: `${web}/commit/${run.headSha}`, ...(run.pull && { pullUrl: `${web}/pull/${run.pull}` }) } : run;
    };
    const withTypical = (run) => ({ ...linked(run), typical: runner.typical(run) });
    const tell = (event, data) => {
        const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        watchers.forEach((watcher) => watcher.write(message));

        if (event === 'machine') {
            history.push({ docker: data.docker, host: data.host });
            history.splice(0, history.length - 90);
        }
    };
    /** The last minutes of the computer, for who opens the screen now. */
    const history = [];
    const machine = () => ({
        ...about,
        ...governor.state(),
        budget: runner.budget,
        watch: runner.watch,
        paused: runner.paused,
        github: runner.github
            ? { repository: runner.github.repository, report: Boolean(reporter) && store.setting('report', true) }
            : null,
    });

    runner.on('run', (run) => tell('run', withTypical(run)));
    runner.on('log', (lines) => tell('log', lines));

    const routes = {
        'GET /api/events': ({ request, response }) => {
            response.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                ...security,
            });
            response.write(': hello\n\n');
            watchers.add(response);
            request.on('close', () => watchers.delete(response));
        },
        'GET /api/runs': ({ response }) => json(response, store.runs.map((run) => brief(linked(run)))),
        'GET /api/machine': ({ response }) => json(response, { ...machine(), history }),
        'GET /api/choices': async ({ response, query }) => {
            const refs = await runner.repo(
                'for-each-ref', '--sort=-committerdate', '--count=200',
                '--format=%(refname)', 'refs/heads', 'refs/remotes/origin',
            );
            const branches = [
                ...new Set(
                    refs
                        .split('\n')
                        .filter((ref) => ref && ref !== 'refs/remotes/origin/HEAD')
                        .map((ref) => ref.replace(/^refs\/(heads|remotes\/origin)\//, '')),
                ),
            ];
            // A pull request has its own newest commit, and says itself why it cannot be run.
            const pull = query.has('pull') ? await runner.commitByHand({ pull: pullNumber(Number(query.get('pull'))) }) : null;
            const branch = pull?.name ?? (query.get('branch') || branches[0]);
            const sha =
                pull?.sha ??
                (isBranch(branch) &&
                    ((await runner.has(`refs/heads/${branch}`)) ?? (await runner.has(`refs/remotes/origin/${branch}`))));
            const workflows = sha ? await runner.workflowsAt(sha) : [];
            json(response, {
                branch,
                branches,
                pulls: runner.github ? await runner.github.openPulls().catch(() => []) : [],
                workflows: workflows.map(({ file, name, on, jobs, problem }) => ({
                    file,
                    name,
                    problem,
                    events: Object.keys(on),
                    jobs: Object.entries(jobs).map(([id, job]) => ({ id, name: String(job.name ?? id) })),
                })),
            });
        },
        'POST /api/runs': async ({ request, response }) => {
            const { branch, pull, file, jobs, ifMissing } = await bodyOf(request);

            if (pull === undefined && !isBranch(branch)) {
                throw new Refused('Name a branch.');
            }

            if (pull !== undefined) {
                pullNumber(pull);
            }

            if (jobs !== undefined && !(Array.isArray(jobs) && jobs.every((job) => typeof job === 'string'))) {
                throw new Refused('Jobs are a list of names.');
            }

            if (jobs?.length && !file) {
                throw new Refused('Choose the workflow that these jobs are in.');
            }

            if (ifMissing !== undefined && typeof ifMissing !== 'boolean') {
                throw new Refused('"ifMissing" is true or false.');
            }

            json(response, (await runner.requestByHand({ branch, pull, file, jobs, ifMissing })).map((run) => brief(linked(run))), 201);
        },
        'POST /api/settings': async ({ request, response }) => {
            const given = await bodyOf(request);

            for (const [name, value] of Object.entries(given)) {
                if (!settings[name]?.(value)) {
                    throw new Refused(`"${name}" cannot be that.`);
                }
            }

            for (const [name, value] of Object.entries(given)) {
                store.set(name, value);
            }

            runner.next();
            governor.look();
            tell('machine', machine());
            json(response, machine());
        },
        /** The small watcher outside Docker says here how the computer itself is doing. */
        'POST /api/host': async ({ request, response }) => {
            const { memoryFree, pressure, busy, heat, onBattery } = await bodyOf(request);

            if (![memoryFree, pressure, heat].every(Number.isFinite)) {
                throw new Refused('Not a reading.');
            }

            governor.host = {
                at: Date.now(),
                memoryFree,
                pressure,
                heat,
                busy: Number.isFinite(busy) ? busy : null,
                onBattery: Boolean(onBattery),
            };
            json(response, {});
        },
    };

    const ofRun = {
        'GET ': ({ response, run }) => json(response, withTypical(run)),
        'GET log': ({ response, run, query }) => {
            const from = query.get('from');
            const [job, step] = [query.get('job') ?? '', query.get('step') ?? ''];

            json(
                response,
                store.readLines(run, job, step, {
                    from: from === null ? undefined : Math.max(0, Number(from) || 0),
                    limit: Math.min(50_000, Number(query.get('limit')) || 2_000),
                }),
            );
        },
        'GET report': ({ response, run }) => {
            if (run.status !== 'completed') {
                throw new Refused('This run has not ended yet.');
            }

            response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', ...security });
            response.end(runner.textOf(run));
        },
        'POST cancel': async ({ response, run }) => {
            await runner.cancel(run, 'cancelled by user');
            json(response, {});
        },
        'POST first': ({ response, run }) => {
            if (run.status !== 'queued') {
                throw new Refused('This run is no longer waiting.');
            }

            runner.moveToFront(run);
            json(response, {});
        },
        'POST rerun': async ({ request, response, run }) => {
            const { failedOnly } = await bodyOf(request);
            json(response, brief(linked(await runner.rerun(run, failedOnly === true))), 201);
        },
        'POST report': async ({ response, run }) => {
            if (!reporter) {
                throw new Refused('Start with "local-actions up --report" to tell GitHub.');
            }

            await runner.report(run, true);
            json(response, run.report ?? {});
        },
    };

    async function answer(request, response) {
        const { pathname, searchParams: query } = new URL(request.url, 'http://localhost');
        const route = routes[`${request.method} ${pathname}`];

        if (route) {
            return route({ request, response, query });
        }

        const [, number, rest = ''] = /^\/api\/runs\/(\d+)(?:\/(.+))?$/.exec(pathname) ?? [];

        if (number) {
            const run = store.find(number);

            if (!run) {
                throw new Refused('There is no such run.', 404);
            }

            if (request.method === 'GET' && rest.startsWith('artifacts/')) {
                return sendFile(response, store.artifactFolder(run), decodeURIComponent(rest.slice(10)));
            }

            const own = ofRun[`${request.method} ${rest}`];

            if (own) {
                return own({ request, response, query, run });
            }
        }

        if (request.method === 'GET' && !pathname.startsWith('/api/')) {
            return sendFile(response, publicFolder, pathname === '/' ? 'index.html' : pathname);
        }

        throw new Refused('Not found', 404);
    }

    return {
        tell,
        machine,
        async handle(request, response) {
            if (!isAllowed(request)) {
                json(response, { message: 'Refused' }, 403);

                return;
            }

            try {
                await answer(request, response);
            } catch (error) {
                if (!response.headersSent) {
                    json(response, { message: error.stderr?.trim() || error.message }, error.status ?? 422);
                }
            }
        },
    };
}
