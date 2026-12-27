import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { containerName, openGate, refusal } from '../lib/gate.mjs';
import { Store } from '../lib/store.mjs';
import { temporary } from './helpers.mjs';

const GB = 1024 ** 3;

test('containers are named as act names them', () => {
    // From a real container of act 0.2.99.
    assert.equal(
        containerName('act', 'ci/Mutation testing on changed classes'),
        'act-ci-Mutation-testing-on-changed-classes-63d410e048270e6ffbe8d8597b735f3d0121e8ed6745e2a292fdfb3e70bfb798',
    );
});

test('a job that wants a part of this computer is refused', () => {
    const asks = (HostConfig) => refusal({ HostConfig });

    assert.match(asks({ Binds: ['/var/run/docker.sock:/var/run/docker.sock'] }), /folder of this computer/);
    assert.match(asks({ Binds: ['/:/host'] }), /folder/);
    assert.match(asks({ Mounts: [{ Type: 'bind', Source: '/etc', Target: '/etc' }] }), /folder/);
    assert.match(asks({ Privileged: true }), /privileged/);
    assert.match(asks({ Devices: [{}] }), /devices/);
    assert.match(asks({ PidMode: 'host' }), /rights/);
    assert.match(asks({ CapAdd: ['SYS_ADMIN'] }), /rights/);
    assert.match(asks({ SecurityOpt: ['seccomp=unconfined'] }), /rights/);
    assert.equal(asks({ Binds: ['tools:/tools'], Mounts: [{ Type: 'volume', Source: 'a', Target: '/a' }] }), null);
    assert.equal(refusal({}), null);
});

async function setUp(t) {
    const folder = temporary(t);
    const calls = [];
    const fail = {};
    // Stands in for Docker, and writes down what reaches it.
    const docker = createServer(async (message, response) => {
        let body = '';
        for await (const part of message) body += part;
        calls.push({ route: `${message.method} ${message.url}`, body: body && JSON.parse(body) });
        const isMade = message.url.includes('/containers/create');
        response.writeHead(isMade && fail.create ? 500 : isMade ? 201 : 200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(isMade ? { Id: `id-${calls.length}` } : { Name: '/of-somebody-else' }));
    });
    docker.on('upgrade', (message, socket) => {
        socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
        socket.on('data', (data) => socket.end(`echo ${data}`));
    });
    await new Promise((done) => docker.listen(join(folder, 'docker.sock'), done));
    const store = new Store(folder);
    const admitted = [];
    const released = [];
    const governor = {
        admit: async (name) => admitted.push(name),
        release: (name) => released.push(name),
        memoryLimit: () => 6 * GB,
        processorsNow: () => 3,
    };
    const path = join(folder, 'gate.sock');
    const gate = await openGate({
        path, run: 7, instance: 'app-1a2b3c', caches: { '/root/.npm': 'cache-npm' }, governor, store, factsOf: () => ({}), socket: join(folder, 'docker.sock'),
    });
    t.after(() => {
        gate.close();
        docker.close();
        store.close();
    });
    const ask = (method, url, data) =>
        new Promise((resolve, reject) => {
            const call = request({ socketPath: path, method, path: url, agent: false }, async (response) => {
                let text = '';
                for await (const part of response) text += part;
                resolve({ status: response.statusCode, data: text ? JSON.parse(text) : null });
            });
            call.on('error', reject);
            call.end(data && JSON.stringify(data));
        });

    return { ask, calls, admitted, released, store, gate, path, fail };
}

const job = containerName('act', 'app-1a2b3c 7 ci/tests');
const wanted = {
    Entrypoint: ['tail', '-f', '/dev/null'],
    HostConfig: { Mounts: [{ Type: 'volume', Source: 'act-toolcache', Target: '/opt/hostedtoolcache' }, { Type: 'volume', Source: `${job}-env`, Target: '/var/run/act' }] },
};

test('a job is let in first, and gets limits, our label and volumes of our own', async (t) => {
    const { ask, calls, admitted, store } = await setUp(t);
    const { status } = await ask('POST', `/v1.51/containers/create?name=${job}`, wanted);
    const { HostConfig: host, Labels: labels } = calls[0].body;

    assert.equal(status, 201);
    assert.deepEqual(admitted, [job]);
    assert.equal(host.Memory, 6 * GB);
    assert.equal(host.NanoCpus, 3e9);
    assert.deepEqual(host.Mounts.map(({ Source }) => Source), ['local-actions-app-1a2b3c-tools', `${job}-env`, 'cache-npm']);
    assert.deepEqual(labels, { 'local-actions.instance': 'app-1a2b3c', 'local-actions.run': '7' });
    assert.deepEqual(store.made(7).map(({ kind, name }) => [kind, name]).sort(), [['container', job], ['volume', `${job}-env`]].sort());
});

test('what is refused never reaches Docker', async (t) => {
    const { ask, calls, store } = await setUp(t);
    const { status } = await ask('POST', `/containers/create?name=${job}`, { HostConfig: { Binds: ['/:/host'] } });

    assert.equal(status, 403);
    assert.equal(calls.length, 0);
    assert.deepEqual(store.made(), []);
});

test('only what this run made can be removed', async (t) => {
    const { ask, calls, released } = await setUp(t);
    const { data } = await ask('POST', `/containers/create?name=${job}`, wanted);

    assert.equal((await ask('DELETE', '/v1.51/containers/abc?force=1')).status, 404);
    assert.equal((await ask('DELETE', '/v1.51/volumes/my-database')).status, 404);
    assert.equal((await ask('DELETE', '/v1.51/networks/bridge')).status, 404);
    assert.equal((await ask('POST', '/v1.51/volumes/prune')).status, 403);
    assert.ok(!calls.some(({ route }) => /DELETE|prune/.test(route)));

    assert.equal((await ask('DELETE', `/v1.51/containers/${data.Id}?force=1`)).status, 200);
    assert.equal((await ask('DELETE', `/v1.51/volumes/${job}-env`)).status, 200);
    assert.deepEqual(released, [job]);
});

test('a service starts with its job, and counts with it', async (t) => {
    const { ask, admitted, gate } = await setUp(t);
    const network = `${job}-tests-network`;
    await ask('POST', '/networks/create', { Name: network });
    await ask('POST', `/containers/create?name=${containerName(job, 'redis')}`, { HostConfig: { NetworkMode: network } });

    assert.deepEqual(admitted, [job]);
    assert.equal(gate.containersOf(job).length, 1);
});

test('steps can talk with their container', async (t) => {
    const { path } = await setUp(t);
    const answer = await new Promise((resolve, reject) => {
        request({ socketPath: path, method: 'POST', path: '/exec/1/start', headers: { Connection: 'Upgrade', Upgrade: 'tcp' } })
            .on('upgrade', (response, socket) => {
                socket.write('hi');
                socket.on('data', (data) => resolve(String(data)));
            })
            .on('error', reject)
            .end();
    });

    assert.equal(answer, 'echo hi');
});

test('the ways around the rules are closed too', () => {
    const asks = (HostConfig) => refusal({ HostConfig });
    const mount = (DriverConfig) => ({ Mounts: [{ Type: 'volume', Source: 'x', Target: '/x', VolumeOptions: { DriverConfig } }] });

    assert.match(asks({ VolumesFrom: ['local-actions-app'] }), /another container/);
    assert.match(asks(mount({ Name: 'local', Options: { type: 'none', o: 'bind', device: '/' } })), /stored/);
    assert.match(asks({ DeviceCgroupRules: ['a *:* rwm'] }), /devices/);

    for (const one of [{ PidMode: 'container:x' }, { IpcMode: 'container:x' }, { CgroupParent: '/x' }, { MaskedPaths: [] }, { ReadonlyPaths: [] }]) {
        assert.match(asks(one), /rights/, JSON.stringify(one));
    }

    // What act itself sends.
    assert.equal(asks({ MaskedPaths: null, ReadonlyPaths: null, PidMode: '', IpcMode: '', CgroupParent: '', VolumesFrom: null, UsernsMode: '' }), null);
});

test('a volume or a network of somebody else is never reached by its name', async (t) => {
    const { ask, calls, store, released } = await setUp(t);
    await ask('POST', `/containers/create?name=${job}`, {
        ...wanted,
        HostConfig: { Binds: ['shop_mysql:/theirs:ro'], Mounts: [{ Type: 'volume', Source: 'local-actions-app-1a2b3c-data', Target: '/d' }] },
    });
    const { Binds, Mounts } = calls.at(-1).body.HostConfig;

    assert.deepEqual(Binds, ['act-app-1a2b3c-7-volume-shop_mysql:/theirs:ro']);
    assert.equal(Mounts[0].Source, 'act-app-1a2b3c-7-volume-local-actions-app-1a2b3c-data');
    assert.ok(store.made(7).some(({ name }) => name === 'act-app-1a2b3c-7-volume-shop_mysql'));

    const before = calls.filter(({ route }) => route.includes('create')).length;
    assert.equal((await ask('POST', `/containers/create?name=${job}`, { ...wanted, HostConfig: { NetworkMode: 'shop_default' } })).status, 403);
    assert.equal((await ask('POST', `/containers/create?name=${job}`, { ...wanted, HostConfig: { NetworkMode: 'container:shop-db' } })).status, 403);
    assert.equal((await ask('POST', `/containers/create?name=${job}`, { ...wanted, NetworkingConfig: { EndpointsConfig: { shop_default: {} } } })).status, 403);
    assert.equal((await ask('POST', '/networks/shop_default/connect', { Container: 'x' })).status, 403);
    assert.equal((await ask('POST', '/volumes/create', { Name: 'x', DriverOpts: { device: '/' } })).status, 403);
    assert.equal(calls.filter(({ route }) => /create|connect/.test(route)).length, before);
    assert.ok(released.includes(job));
});

test('a job that breaks while it is set up gives its place back', async (t) => {
    const { ask, released, fail } = await setUp(t);
    const network = `${job}-tests-network`;
    await ask('POST', '/networks/create', { Name: network });
    fail.create = true;
    const { status } = await ask('POST', `/containers/create?name=${containerName(job, 'redis')}`, { HostConfig: { NetworkMode: network } });

    assert.equal(status, 500);
    assert.deepEqual(released, [job]);
});
