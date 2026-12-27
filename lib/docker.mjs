import { request } from 'node:http';

/* The few things we ask Docker ourselves, over its own socket. */

export const SOCKET = '/var/run/docker.sock';

export function askDocker(method, path, data) {
    return new Promise((resolve, reject) => {
        const body = data && JSON.stringify(data);
        const call = request(
            {
                socketPath: SOCKET,
                method,
                path,
                headers: body
                    ? {
                          'Content-Type': 'application/json',
                          'Content-Length': Buffer.byteLength(body),
                      }
                    : {},
            },
            (response) => {
                let text = '';
                response.on('data', (part) => (text += part));
                response.on('end', () =>
                    response.statusCode < 400
                        ? resolve(text ? JSON.parse(text) : null)
                        : reject(Object.assign(new Error(text), { status: response.statusCode })),
                );
            },
        );
        call.setTimeout(20_000, () => call.destroy(new Error('Docker did not answer')));
        call.on('error', reject);
        call.end(body);
    });
}

export async function dockerInfo() {
    const info = await askDocker('GET', '/info');

    return {
        version: info.ServerVersion,
        cpus: info.NCPU,
        memory: info.MemTotal,
        architecture: info.Architecture,
    };
}

/** What a container holds in memory now, without the files that Linux only keeps at hand. */
export async function memoryOf(id) {
    const { memory_stats: memory } = await askDocker(
        'GET',
        `/containers/${id}/stats?stream=false&one-shot=true`,
    );

    return memory?.usage ? memory.usage - (memory.stats?.inactive_file ?? 0) : 0;
}

export const limitProcessors = (id, processors) =>
    askDocker('POST', `/containers/${id}/update`, {
        NanoCpus: Math.round(processors * 1e9),
    });

const paths = {
    container: (name) => `/containers/${encodeURIComponent(name)}?force=1&v=1`,
    network: (name) => `/networks/${encodeURIComponent(name)}`,
    volume: (name) => `/volumes/${encodeURIComponent(name)}`,
};

/** Removes what is written down as made by us, by its exact name, and nothing else. */
export async function removeMade(store, run) {
    const order = ['container', 'network', 'volume'];
    const made = store
        .made(run)
        .sort((one, other) => order.indexOf(one.kind) - order.indexOf(other.kind));

    for (const { kind, name } of made) {
        try {
            await askDocker('DELETE', paths[kind](name));
        } catch (error) {
            if (error.status !== 404) {
                console.error(`Could not remove the ${kind} ${name}: ${error.message}`);
                continue;
            }
        }

        store.forget(kind, name);
    }

    return made.length;
}
