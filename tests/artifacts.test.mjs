import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { known, openArtifacts, ownAddress, withWholeSignature } from '../lib/artifacts.mjs';

const CREATE = '/twirp/github.actions.results.api.v1.ArtifactService/CreateArtifact';

test('what act does not know about an artifact is left out, however it is written', () => {
    assert.deepEqual(JSON.parse(known('{"name":"a","version":7,"mime_type":"application/zip","workflow_run_backend_id":"1","workflowJobRunBackendId":"2"}')), {
        name: 'a', version: 7, workflow_run_backend_id: '1', workflowJobRunBackendId: '2',
    });
});

test('a signature is made whole, and the rest of the address stays as it is', () => {
    const bare = 'mO7y35r4GyjN7fwg0DTv3-Fv1NDXD84KLEgLpoPOtDI';

    for (const end of ['', '=', '%3D']) {
        assert.equal(withWholeSignature(`/x?sig=${bare}${end}&expires=2026-01-01+21%3A48%3D&comp=block`), `/x?sig=${bare}=&expires=2026-01-01+21%3A48%3D&comp=block`);
    }

    assert.equal(withWholeSignature('/x?design=abc'), '/x?design=abc');
    assert.equal(withWholeSignature('/x'), '/x');
});

test('the address is one that other containers can reach', () => {
    const lo = [{ family: 'IPv4', internal: true, address: '127.0.0.1' }];

    assert.equal(ownAddress({ lo, eth0: [{ family: 'IPv6', internal: false, address: 'fe80::1' }, { family: 'IPv4', internal: false, address: '172.17.0.3' }] }), '172.17.0.3');
    assert.equal(ownAddress({ lo }), '127.0.0.1');
});

test('requests go on to act, with the host they were sent to and all of their content', async (t) => {
    const got = [];
    const act = createServer(async (request, response) => {
        const body = Buffer.concat(await request.toArray());
        got.push({ method: request.method, url: request.url, host: request.headers.host, token: request.headers.authorization, size: body.length, body: body.length < 200 ? String(body) : null });
        response.writeHead(request.url === '/no' ? 401 : 201, { 'x-act': 'yes' }).end('done');
    });
    await new Promise((resolve) => act.listen(0, '127.0.0.1', resolve));
    const server = await openArtifacts({ address: '127.0.0.1', port: 0, to: act.address().port });
    t.after(() => (server.close(), act.close()));
    const here = `127.0.0.1:${server.address().port}`;
    const send = (path, options) => fetch(`http://${here}${path}`, options);

    const made = await send(CREATE, { method: 'POST', headers: { Authorization: 'Bearer x' }, body: JSON.stringify({ name: 'é', mimeType: 'a/b' }) });
    assert.deepEqual([made.status, made.headers.get('x-act'), await made.text()], [201, 'yes', 'done']);
    assert.deepEqual([got[0].body, got[0].host, got[0].token], ['{"name":"é"}', here, 'Bearer x']);

    await send('/up?sig=abc&comp=block', { method: 'PUT', body: Buffer.alloc(3_000_000, 1) });
    assert.deepEqual([got[1].method, got[1].url, got[1].size], ['PUT', '/up?sig=abc=&comp=block', 3_000_000]);
    assert.equal((await send('/no')).status, 401);

    assert.equal((await send(CREATE, { method: 'POST', body: 'not json' })).status, 400);
    assert.equal((await send(CREATE, { method: 'POST', body: 'x'.repeat(200_000) })).status, 413);
    assert.equal(got.length, 3);
    await new Promise((resolve) => (act.close(resolve), act.closeAllConnections()));
    assert.equal((await send('/later')).status, 502);
});
