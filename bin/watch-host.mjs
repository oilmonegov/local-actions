#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { watchHost } from '../lib/host.mjs';
import { watcherFile } from '../lib/launch.mjs';

/* Started by "local-actions up". Ends by itself when the runner is gone, or when a newer one has started. */

const [id, port] = process.argv.slice(2);

function isCurrent() {
    try {
        return readFileSync(watcherFile(id), 'utf8') === String(process.pid);
    } catch {
        return true;
    }
}

await watchHost(`http://127.0.0.1:${port}`, { isCurrent });
