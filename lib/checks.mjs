import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDER } from './config.mjs';

/* Ready-made checks. Each is an ordinary workflow, copied into the repository, where the team can change it. */

const folder = fileURLToPath(new URL('../checks', import.meta.url));

export const listChecks = () =>
    readdirSync(folder)
        .filter((file) => file.endsWith('.yml'))
        .map((file) => ({
            name: file.slice(0, -4),
            about: readFileSync(join(folder, file), 'utf8').split('\n')[0].replace(/^# /, ''),
        }));

/** Copies a check, or the workflow that shows reports. Never over a file that is there. */
export function addCheck(root, name) {
    const isReport = name === 'github-report';

    if (!isReport && !listChecks().some((check) => check.name === name)) {
        throw new Error(
            `There is no check "${name}". Choose from: ${[...listChecks().map((check) => check.name), 'github-report'].join(', ')}.`,
        );
    }

    const source = isReport
        ? fileURLToPath(new URL('../templates/local-actions-report.yml', import.meta.url))
        : join(folder, `${name}.yml`);
    const target = isReport
        ? join('.github', 'workflows', 'local-actions-report.yml')
        : join(FOLDER, 'workflows', `${name}.yml`);

    if (existsSync(join(root, target))) {
        throw new Error(`${target} is there already.`);
    }

    mkdirSync(join(root, target, '..'), { recursive: true });
    writeFileSync(join(root, target), readFileSync(source));

    return target;
}
