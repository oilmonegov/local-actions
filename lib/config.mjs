import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/* What a repository may set in .local-actions/config.json. Everything has a default, so the file is optional. */

export const FOLDER = '.local-actions';

export const defaults = {
    /** The first port to try. The next free one is taken when it is busy. */
    port: 4500,
    /** The budget: at most this many jobs at once, or "auto" for as many as the computer has room for. */
    jobs: 2,
    /** The part of Docker's processors that all jobs together may use. */
    cpuShare: 0.6,
    /** The part of Docker's memory that all jobs together may use. */
    memoryShare: 0.75,
    /** How many runs to keep. */
    keep: 200,
    /** What starts by itself: "all" pushed branches, only open "pulls", a list of branches, or false for nothing. */
    watch: 'all',
    /** The branch pull requests go to. Found from the repository when not set. */
    defaultBranch: null,
    /** The image that stands in for GitHub's ubuntu machines. */
    image: 'catthehacker/ubuntu:act-latest',
    /** Build that image instead: "php", or the path of a Dockerfile in the repository. */
    machine: null,
    machineArgs: {},
    /** Images for other "runs-on" labels. */
    platforms: {},
    /** Folders that jobs keep between runs, as { "npm": "/root/.npm" }. */
    caches: {},
    /** How "up --report" tells GitHub: "comment" on the pull request, or "check" through a small workflow. */
    report: 'comment',
    /** owner/name on GitHub. Read from the "origin" remote when not set. */
    repository: null,
};

const isObject = (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isWhole = (value, least, most) =>
    Number.isInteger(value) && value >= least && value <= most;

/** Whether this says what starts runs by itself. */
export const isWatch = (value) =>
    ['all', 'pulls', false].includes(value) ||
    (Array.isArray(value) &&
        value.length > 0 &&
        value.every((name) => typeof name === 'string' && name.trim() !== ''));

export const isShare = (value) =>
    typeof value === 'number' && value >= 0.1 && value <= 1;

export const isJobs = (value) => value === 'auto' || isWhole(value, 1, 64);

const rules = {
    port: [(value) => isWhole(value, 1024, 65535), 'a port from 1024 to 65535'],
    jobs: [
        isJobs,
        '"auto" or a whole number from 1',
    ],
    cpuShare: [(value) => isShare(value), 'a number from 0.1 to 1'],
    memoryShare: [(value) => isShare(value), 'a number from 0.1 to 1'],
    keep: [(value) => isWhole(value, 1, 10_000), 'a whole number from 1'],
    watch: [
        (value) => isWatch(value),
        '"all", "pulls", a list of branches, or false',
    ],
    image: [
        (value) => typeof value === 'string' && /^[\w][\w./:@-]*$/.test(value),
        'the name of an image',
    ],
    machine: [
        (value) => value === null || typeof value === 'string',
        '"php", or the path of a Dockerfile',
    ],
    machineArgs: [isObject, 'an object of build arguments'],
    platforms: [
        // act takes "-self-hosted" for "without a container", which would be beside Docker's socket.
        (value) => isObject(value) && Object.values(value).every((image) => typeof image === 'string' && /^\w[\w./:@-]*$/.test(image)),
        'an object of labels and names of images',
    ],
    caches: [
        (value) =>
            isObject(value) &&
            Object.entries(value).every(
                ([name, path]) =>
                    /^[a-z0-9-]+$/.test(name) && /^\/[\w./-]+$/.test(path),
            ),
        'an object of names (a-z, 0-9, -) and absolute folders',
    ],
    report: [
        (value) => ['comment', 'check'].includes(value),
        '"comment" or "check"',
    ],
    defaultBranch: [
        (value) => value === null || typeof value === 'string',
        'the name of a branch',
    ],
    repository: [
        (value) => value === null || /^[\w.-]+\/[\w.-]+$/.test(value),
        '"owner/name"',
    ],
};

export function checkConfig(given) {
    if (!isObject(given)) {
        throw new Error('The configuration must be a JSON object.');
    }

    for (const [name, value] of Object.entries(given)) {
        if (name === '$schema') {
            continue;
        }

        if (!rules[name]) {
            throw new Error(
                `Unknown setting "${name}". Known: ${Object.keys(rules).join(', ')}.`,
            );
        }

        const [isRight, wanted] = rules[name];

        if (!isRight(value)) {
            throw new Error(`"${name}" must be ${wanted}.`);
        }
    }

    const { $schema, ...settings } = given;

    return { ...defaults, ...settings };
}

/** Whether the file itself says this, or it is only the default. */
export function isConfigured(root, name) {
    try {
        return name in JSON.parse(readFileSync(join(root, FOLDER, 'config.json'), 'utf8'));
    } catch {
        return false;
    }
}

export function readConfig(root) {
    const path = join(root, FOLDER, 'config.json');

    if (!existsSync(path)) {
        return { ...defaults };
    }

    try {
        return checkConfig(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
        throw new Error(`${path}: ${error.message}`);
    }
}

/**
 * The names of everything one repository gets in Docker. They hold a mark made from the repository's path, so two
 * repositories, or two copies of one, never touch each other's.
 */
export function instanceOf(gitFolder) {
    const path = realpathSync(gitFolder);
    const repo = basename(path) === '.git' ? basename(dirname(path)) : basename(path, '.git');
    const slug =
        repo
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 24)
            .replace(/^-+|-+$/g, '') || 'repo';
    const id = `${slug}-${createHash('sha256').update(path).digest('hex').slice(0, 6)}`;

    return { id, repo, gitFolder: path, container: `local-actions-${id}` };
}

export function findRepository(from = process.cwd()) {
    const git = (...args) =>
        execFileSync('git', args, {
            cwd: from,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();

    try {
        return {
            root: git('rev-parse', '--show-toplevel'),
            ...instanceOf(
                git('rev-parse', '--path-format=absolute', '--git-common-dir'),
            ),
        };
    } catch {
        throw new Error('This is not a git repository. Go into one first.');
    }
}
