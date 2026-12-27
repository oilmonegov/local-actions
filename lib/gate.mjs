import { createHash } from 'node:crypto';
import { chmodSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { SOCKET } from './docker.mjs';

/*
 * Stands between act and Docker. act talks to this socket as if it were Docker's, and everything goes through, except:
 *
 * - a job waits here until the governor lets it in,
 * - each container gets a limit of memory and processors, and our label,
 * - a container that wants a folder of this computer, Docker's socket or full rights is refused,
 * - what is made is written down, and only what is written down can be removed.
 */

/** The name act gives a container: the parts, made safe and cut off, and a mark of the whole. */
export function containerName(...parts) {
    const name = parts
        .join('-')
        .replace(/[^a-zA-Z0-9]/g, '-')
        .replaceAll('--', '-');
    const mark = createHash('sha256').update(name).digest('hex');

    return `${name.slice(0, 63).replace(/^-+|-+$/g, '')}-${mark}`;
}

const JOB = /^(act-.*?-[0-9a-f]{64})(?:-|$)/;
const jobIn = (name) => JOB.exec(name ?? '')?.[1] ?? null;

/** The reason a container may not be made, or null. */
export function refusal({ HostConfig: host = {} }) {
    const binds = [
        ...(host.Binds ?? []).map((bind) => bind.split(':')[0]),
        ...(host.Mounts ?? [])
            .filter(({ Type }) => Type === 'bind')
            .map(({ Source }) => Source),
    ].filter((source) => /^[/.~]/.test(source));

    if (binds.length) {
        return `A job may not use a folder of this computer (${binds[0]}).`;
    }

    if (host.Privileged) {
        return 'A job may not run with full rights over this computer (privileged).';
    }

    if (host.VolumesFrom?.length) {
        return 'A job may not use the volumes of another container.';
    }

    if ((host.Mounts ?? []).some(({ VolumeOptions }) => VolumeOptions?.DriverConfig?.Name || VolumeOptions?.DriverConfig?.Options)) {
        return 'A job may not choose how a volume is stored.';
    }

    if (host.Devices?.length || host.DeviceRequests?.length || host.DeviceCgroupRules?.length) {
        return 'A job may not use the devices of this computer.';
    }

    return ['PidMode', 'IpcMode', 'UTSMode', 'UsernsMode', 'CgroupnsMode'].some((mode) => /^(host$|container:)/.test(host[mode] ?? '')) ||
        host.CgroupParent ||
        // An empty list shows what Docker hides from a container. null leaves it as it is.
        Array.isArray(host.MaskedPaths) ||
        Array.isArray(host.ReadonlyPaths) ||
        (host.CapAdd ?? []).some((name) => /^(CAP_)?(ALL|SYS_ADMIN|SYS_MODULE|SYS_PTRACE|SYS_RAWIO|DAC_READ_SEARCH)$/i.test(name)) ||
        (host.SecurityOpt ?? []).some((option) => /unconfined|disable/.test(option))
        ? 'A job may not take rights over this computer.'
        : null;
}

async function bodyOf(message) {
    const parts = [];

    for await (const part of message) {
        parts.push(part);
    }

    return Buffer.concat(parts);
}

/**
 * @param {object} options
 * @param {string} options.path where act finds this socket
 * @param {number} options.run
 * @param {string} options.instance
 * @param {Record<string, string>} options.caches volumes, by the folder of a job they are for
 * @param {import('./governor.mjs').Governor} options.governor
 * @param {import('./store.mjs').Store} options.store
 * @param {(name: string) => object} options.factsOf what is known of the job with this container
 */
export function openGate({ path, run, instance, caches, governor, store, factsOf, socket = SOCKET }) {
    /** The containers of each job, for measuring and limiting them. */
    const containers = new Map();
    const names = new Map();
    const prefix = `act-${instance}-${run}-`;
    const isOurs = (name) => typeof name === 'string' && name.startsWith(prefix);

    /**
     * The volume a job really gets. What act makes for this run is as it is. act's tools are ours, for each repository
     * apart. Any other name gets a volume of this run, so that nobody else's data can be reached by its name.
     */
    function volumeFor(name) {
        if (name === 'act-toolcache') {
            return `local-actions-${instance}-tools`;
        }

        const own = isOurs(name) ? name : `${prefix}volume-${name}`;
        store.remember('volume', own, run);

        return own;
    }

    /** Whether a container may be on this network: one of this run, or one that holds nobody's containers. */
    const isOwnNetwork = async (mode = '') =>
        ['', 'default', 'bridge', 'host', 'none'].includes(mode) ||
        isOurs(mode) ||
        isOurs(mode.startsWith('container:') ? await nameOf('container', mode.slice(10)) : await nameOf('network', mode));

    const refuse = (response, status, message) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ message }));
    };

    function forward(message, response, body, onAnswer) {
        const headers = { ...message.headers };

        if (body) {
            delete headers['transfer-encoding'];
            headers['content-length'] = body.length;
        }

        const call = request(
            { socketPath: socket, method: message.method, path: message.url, headers },
            async (answer) => {
                if (onAnswer) {
                    let text;

                    try {
                        text = await bodyOf(answer);
                        onAnswer(answer.statusCode, text);
                    } catch {
                        // act went away in the middle of an answer. What was made is written down, and is removed.
                        response.destroy();

                        return;
                    }

                    const own = { ...answer.headers, 'content-length': text.length };
                    delete own['transfer-encoding'];
                    response.writeHead(answer.statusCode, own);
                    response.end(text);

                    return;
                }

                response.writeHead(answer.statusCode, answer.headers);
                response.flushHeaders();
                answer.pipe(response);
            },
        );
        call.on('error', (error) =>
            response.headersSent ? response.destroy() : refuse(response, 502, error.message),
        );
        response.on('close', () => !response.writableFinished && call.destroy());

        if (body) {
            call.end(body);
        } else {
            message.pipe(call);
        }
    }

    async function letIn(job, response) {
        const stopped = new AbortController();
        const stop = () => stopped.abort();
        response.on('close', stop);
        // act says which job this is on another channel, a moment before.
        await new Promise((resolve) => setTimeout(resolve, 100));
        await governor.admit(job, { ...factsOf(job), run }, stopped.signal);
        response.off('close', stop);

        if (response.destroyed) {
            governor.release(job);
            throw new Error('The job was stopped while it waited.');
        }
    }

    async function makeContainer(message, response, name) {
        const wanted = JSON.parse(await bodyOf(message));
        const host = (wanted.HostConfig ??= {});
        const isJob = wanted.Entrypoint?.[0] === 'tail';
        const job = isJob ? name : jobIn(host.NetworkMode);
        const networks = [host.NetworkMode, ...Object.keys(wanted.NetworkingConfig?.EndpointsConfig ?? {})];
        const reason =
            refusal(wanted) ??
            ((await Promise.all(networks.map(isOwnNetwork))).every(Boolean) ? null : 'A job may not join a network of somebody else.');

        if (reason) {
            // The job ends here, and must not keep the place it was given.
            governor.release(job);
            refuse(response, 403, reason);

            return;
        }

        host.Binds &&= host.Binds.map((bind) => {
            const [source, ...rest] = bind.split(':');

            return rest.length ? [volumeFor(source), ...rest].join(':') : bind;
        });

        for (const mount of host.Mounts ?? []) {
            if (mount.Type === 'volume' && mount.Source) {
                mount.Source = volumeFor(mount.Source);
            }
        }

        if (isJob) {
            await letIn(name, response);
            host.Mounts = [
                ...(host.Mounts ?? []),
                ...Object.entries(caches).map(([Target, Source]) => ({ Type: 'volume', Source, Target })),
            ];
        }

        const most = governor.memoryLimit();
        host.Memory = host.Memory ? Math.min(host.Memory, most) : most;
        host.NanoCpus = Math.round(governor.processorsNow() * 1e9);
        delete host.CpuQuota;
        delete host.CpuPeriod;
        wanted.Labels = {
            ...wanted.Labels,
            'local-actions.instance': instance,
            'local-actions.run': String(run),
        };

        store.remember('container', name, run);
        forward(message, response, Buffer.from(JSON.stringify(wanted)), (status, text) => {
            if (status >= 400) {
                store.forget('container', name);
                // Without its container, or a service of it, the job is over. If act tries again, it is let in again.
                governor.release(job);

                return;
            }

            const { Id } = JSON.parse(text);
            names.set(Id, name);
            // A container that a step starts for itself shares the network of its job's.
            const owner = job ?? names.get(host.NetworkMode?.replace(/^container:/, '')) ?? null;

            if (owner) {
                containers.set(owner, [...(containers.get(owner) ?? []), Id]);
            }
        });
    }

    async function answer(message, response) {
        const url = new URL(message.url, 'http://docker');
        const route = `${message.method} ${url.pathname.replace(/^\/v[\d.]+/, '')}`;

        if (route === 'POST /containers/create') {
            await makeContainer(message, response, url.searchParams.get('name'));

            return;
        }

        if (route === 'POST /networks/create') {
            const body = await bodyOf(message);
            const { Name } = JSON.parse(body);
            const job = jobIn(Name);

            if (job) {
                await letIn(job, response);
            }

            store.remember('network', Name, run);
            forward(message, response, body, (status) => status >= 400 && governor.release(job));

            return;
        }

        if (route === 'POST /volumes/create') {
            const wanted = JSON.parse(await bodyOf(message));

            if (Object.keys(wanted.DriverOpts ?? {}).length) {
                refuse(response, 403, 'A job may not choose how a volume is stored.');

                return;
            }

            if (wanted.Name) {
                wanted.Name = volumeFor(wanted.Name);
            }

            forward(message, response, Buffer.from(JSON.stringify(wanted)), () => {});

            return;
        }

        const [, kind, given] = /^DELETE \/(container|network|volume)s\/([^/]+)$/.exec(route) ?? [];

        if (kind) {
            const id = decodeURIComponent(given);
            const ours = store.made(run).filter((one) => one.kind === kind);
            const name = await nameOf(kind, id);

            if (!ours.some((one) => one.name === name)) {
                refuse(response, 404, `No such ${kind} of ours: ${id}`);

                return;
            }

            forward(message, response, Buffer.alloc(0), (status) => {
                if (status < 400 || status === 404) {
                    store.forget(kind, name);

                    if (kind === 'container') {
                        containers.delete(name);
                        governor.release(name);
                    } else if (kind === 'network') {
                        governor.release(jobIn(name));
                    }
                }
            });

            return;
        }

        if (/^POST \/(?:containers|images|networks|volumes|build)\/?prune/.test(route)) {
            refuse(response, 403, 'Only what this run made can be removed.');

            return;
        }

        const joined = /^POST \/networks\/([^/]+)\/connect$/.exec(route)?.[1];

        if (joined && !(await isOwnNetwork(decodeURIComponent(joined)))) {
            refuse(response, 403, 'A job may not join a network of somebody else.');

            return;
        }

        forward(message, response);
    }

    /** act removes networks by their id, which we have to look up. */
    async function nameOf(kind, id) {
        if (kind === 'volume') {
            return id;
        }

        if (names.has(id)) {
            return names.get(id);
        }

        return new Promise((resolve) => {
            const path = kind === 'network' ? `/networks/${id}` : `/containers/${id}/json`;
            request({ socketPath: socket, path }, async (found) => {
                const text = await bodyOf(found);

                try {
                    resolve(JSON.parse(text).Name?.replace(/^\//, '') ?? id);
                } catch {
                    resolve(id);
                }
            })
                .on('error', () => resolve(id))
                .end();
        });
    }

    rmSync(path, { force: true });
    const server = createServer((message, response) => {
        answer(message, response).catch((error) => {
            if (!response.headersSent && !response.destroyed) {
                refuse(response, 500, error.message);
            }
        });
    });
    // Steps talk with their container over a connection that stops being HTTP.
    server.on('upgrade', (message, near, head) => {
        const far = connect({ path: socket, allowHalfOpen: true });
        const headers = [];

        for (let index = 0; index < message.rawHeaders.length; index += 2) {
            headers.push(`${message.rawHeaders[index]}: ${message.rawHeaders[index + 1]}`);
        }

        far.write(`${message.method} ${message.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
        far.write(head);
        near.pipe(far).pipe(near);
        near.on('error', () => far.destroy());
        far.on('error', () => near.destroy());
    });
    server.requestTimeout = 0;
    server.headersTimeout = 0;
    server.timeout = 0;

    return new Promise((resolve) =>
        server.listen(path, () => {
            chmodSync(path, 0o600);
            resolve({
                containersOf: (job) => containers.get(job) ?? [],
                close() {
                    server.close();
                    server.closeAllConnections();
                    rmSync(path, { force: true });
                },
            });
        }),
    );
}
