import { createServer, request } from 'node:http';
import { networkInterfaces } from 'node:os';

/*
 * Stands between the jobs and the place where act keeps their artifacts. act does not know all that actions/upload-artifact
 * 7 sends (https://github.com/nektos/act/issues/6114). Everything goes through as it came, except:
 *
 * - what act does not know about a new artifact is left out, because act refuses the whole of it,
 * - a signature gets back the "=" at its end, which the uploader leaves out.
 */

const CREATE = '/twirp/github.actions.results.api.v1.ArtifactService/CreateArtifact';
const KNOWN = new Set(['workflowRunBackendId', 'workflowJobRunBackendId', 'name', 'expiresAt', 'version']);
const camel = (name) => name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());

/** The most that a request to make an artifact may be. What is uploaded goes elsewhere, and has no limit. */
const LONGEST = 100_000;

export function known(text) {
    const asked = JSON.parse(text);

    return JSON.stringify(Object.fromEntries(Object.entries(asked).filter(([name]) => KNOWN.has(camel(name)))));
}

/** Only the signature is changed, because the other parts are signed as they are. */
export const withWholeSignature = (path) =>
    path.replace(/([?&]sig=)([^&]*)/, (_, name, value) => {
        const bare = value.replace(/(=|%3D)+$/i, '');

        return name + bare + '='.repeat((4 - (bare.length % 4)) % 4);
    });

/** The address by which the containers of the jobs find this one. */
export const ownAddress = (all = networkInterfaces()) =>
    Object.values(all)
        .flat()
        .find(({ family, internal }) => family === 'IPv4' && !internal)?.address ?? '127.0.0.1';

/** @returns {Promise<import('node:http').Server>} listens on "address", and hands on to act on this machine itself */
export function openArtifacts({ address, port, to = port }) {
    const server = createServer(async (asked, answer) => {
        const fail = () => (answer.headersSent ? answer.destroy() : answer.writeHead(502).end());
        const options = { host: '127.0.0.1', port: to, method: asked.method, path: withWholeSignature(asked.url), headers: { ...asked.headers } };
        const onward = () =>
            request(options, (found) => {
                answer.writeHead(found.statusCode, found.headers);
                found.on('error', fail).pipe(answer);
            }).on('error', fail);

        if (asked.method !== 'POST' || asked.url !== CREATE) {
            asked.on('error', fail).pipe(onward());

            return;
        }

        try {
            let text = '';

            for await (const part of asked.setEncoding('utf8')) {
                text += part;

                if (text.length > LONGEST) {
                    answer.writeHead(413).end();

                    return;
                }
            }

            const body = Buffer.from(known(text));
            delete options.headers['transfer-encoding'];
            options.headers['content-length'] = body.length;
            onward().end(body);
        } catch {
            answer.writeHead(400).end();
        }
    });

    return new Promise((resolve, reject) => server.once('error', reject).listen(port, address, () => resolve(server)));
}
