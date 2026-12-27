import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

/* Serves the screen with made-up runs: npm run demo. Needs no Docker. */

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT ?? 4599);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** The page, with the made-up runner loaded before the screen itself. */
export const page = () =>
    readFileSync(join(root, 'public/index.html'), 'utf8').replace('<script type="module"', '<script src="demo.js"></script>\n        <script type="module"');

createServer((request, response) => {
    const path = normalize(new URL(request.url, 'http://localhost').pathname);

    try {
        const isPage = path === '/';
        const file = path === '/demo.js' ? join(root, 'demo/demo.js') : join(root, 'public', path);
        const body = isPage ? page() : readFileSync(file);
        response.writeHead(200, { 'Content-Type': isPage ? 'text/html; charset=utf-8' : (types[extname(path)] ?? 'text/plain') });
        response.end(body);
    } catch {
        response.writeHead(404).end();
    }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
