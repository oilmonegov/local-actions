import { readFileSync } from 'node:fs';

/*
 * Decides when one more job may start, and how much of the processors the running ones get, from what is free at that
 * moment and not from what the computer has in total. The limits here hold in every mode, also when somebody asks for
 * many jobs at once.
 */

const GB = 1024 ** 3;
/** What we take a job to need until it has run here once. */
export const UNKNOWN_JOB = 1.5 * GB;
/** After a start, wait for the job to show what it takes before the next one may start. */
const SETTLE = 12_000;
/** What the computer itself said is used for this long. Older, and we do not know how it is. */
const HOST_IS_KNOWN = 30_000;

/**
 * Whether the computer itself has little memory left. macOS warns early, and often with half of the memory free: that
 * mild warning (2) counts only when little is free too. Its serious one (4) always counts.
 */
export const isShort = ({ pressure, memoryFree }) => pressure >= 4 || memoryFree < (pressure >= 2 ? 0.25 : 0.2);

export const gigabytes = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

/** What must stay free inside Docker, for Docker itself and whatever else runs there. */
export const reserveOf = (docker) => Math.max(0.5 * GB, docker.memoryTotal * 0.1);

/**
 * @param {object} now
 * @param {number|'auto'} now.jobs the budget: how many at once
 * @param {number} now.memoryShare the budget: the part of Docker's memory for all jobs together
 * @param {{ports: string[], memory: number|null, peak: number}[]} now.running
 * @param {{memory: number|null, ports: string[]}} now.next
 * @param {{memoryTotal: number, memoryFree: number, busy: number|null}} now.docker
 * @param {{at: number, memoryFree: number, pressure: number, busy: number|null, heat: number, onBattery: boolean}|null} now.host
 * @returns {string|null} why the next job has to wait, or null when it may start
 */
export function reasonToWait({ jobs, memoryShare = 1, running, next, docker, host, lastStart = 0, time = Date.now() }) {
    const known = host && time - host.at < HOST_IS_KNOWN ? host : null;

    // These two hold back even the only job.
    if (known?.heat >= 2) {
        return 'The computer is hot. Waiting for it to cool down.';
    }

    if (known && (known.pressure >= 4 || known.memoryFree < 0.08)) {
        return 'The computer is almost out of memory.';
    }

    if (docker.memoryFree < reserveOf(docker)) {
        return `Docker has only ${gigabytes(docker.memoryFree)} of memory free.`;
    }

    if (running.length === 0) {
        return null;
    }

    if (jobs !== 'auto' && running.length >= jobs) {
        return jobs === 1 ? 'One job goes at a time.' : `${jobs} jobs go at a time.`;
    }

    const port = next.ports.find((one) => running.some(({ ports }) => ports.includes(one)));

    if (port) {
        return `Another job is using port ${port}.`;
    }

    if (time - lastStart < SETTLE) {
        return 'Seeing what the last job takes first.';
    }

    const need = next.memory ? Math.max(0.25 * GB, next.memory * 1.2) : UNKNOWN_JOB;

    if (docker.memoryFree - need < reserveOf(docker)) {
        return `This job needs about ${gigabytes(need)}, and Docker has ${gigabytes(docker.memoryFree)} free.`;
    }

    const taken = running.reduce(
        (sum, { memory, peak = 0 }) => sum + Math.max(peak, memory ?? UNKNOWN_JOB),
        0,
    );

    if (taken + need > docker.memoryTotal * memoryShare) {
        return `The memory budget of ${gigabytes(docker.memoryTotal * memoryShare)} is taken.`;
    }

    if (docker.busy !== null && docker.busy > 0.8) {
        return 'The processors are busy.';
    }

    if (!known) {
        return jobs === 'auto'
            ? 'The computer does not say how warm or full it is, so one job goes at a time.'
            : null;
    }

    if (known.heat >= 1) {
        return 'The computer is getting warm, so one job goes at a time.';
    }

    if (isShort(known)) {
        return 'The computer is short of memory, so one job goes at a time.';
    }

    if (known.busy !== null && known.busy > 0.75) {
        return 'The computer is busy with other work.';
    }

    return known.onBattery && jobs === 'auto'
        ? 'On battery, one job goes at a time.'
        : null;
}

/** The processors each running job may use. Heat lowers it while the jobs run, so they slow down and do not break. */
export function processorsFor({ cpus, share, running, host, time = Date.now() }) {
    const heat = host && time - host.at < HOST_IS_KNOWN ? host.heat : 0;
    const slower = [1, 0.6, 0.35][heat] ?? 0.2;

    return Math.max(0.5, Number(((cpus * share * slower) / Math.max(1, running)).toFixed(2)));
}

const read = (path) => readFileSync(path, 'utf8');

/** Reads how full and busy Docker's machine is. On Linux that is the computer itself. */
export function dockerReader(readFile = read) {
    let before = null;

    return () => {
        const memory = Object.fromEntries(
            readFile('/proc/meminfo')
                .split('\n')
                .map((line) => /^(\w+):\s+(\d+)/.exec(line))
                .filter(Boolean)
                .map(([, name, size]) => [name, Number(size) * 1024]),
        );
        const times = readFile('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
        const all = times.reduce((sum, one) => sum + one, 0);
        const idle = times[3] + (times[4] ?? 0);
        const busy =
            before && all > before.all
                ? 1 - (idle - before.idle) / (all - before.all)
                : null;
        before = { all, idle };

        return { memoryTotal: memory.MemTotal, memoryFree: memory.MemAvailable, busy };
    };
}

/** Lets jobs in one by one, and keeps the running ones within their share. */
export class Governor {
    constructor({ cpus, readDocker, usage, limit, settings }) {
        Object.assign(this, { cpus, readDocker, usage, limit, settings });
        this.host = null;
        this.docker = readDocker();
        this.running = new Map();
        this.waiting = [];
        this.lastStart = 0;
        this.processors = null;
        this.onChange = () => {};
    }

    /** Waits until the job with this name may start. Asking twice for one that runs changes nothing. */
    admit(name, facts, signal) {
        // It is too late to be told of a signal that was given before.
        if (signal?.aborted) {
            return Promise.reject(new Error('The job was stopped while it waited.'));
        }

        if (this.running.has(name)) {
            return Promise.resolve();
        }

        const already = this.waiting.find((one) => one.name === name);

        if (already) {
            return already.promise;
        }

        const one = { name, ...facts, reason: null };
        one.promise = new Promise((resolve, reject) => Object.assign(one, { resolve, reject }));
        signal?.addEventListener('abort', () => {
            this.waiting = this.waiting.filter((other) => other !== one);
            one.reject(new Error('The job was stopped while it waited.'));
        });
        this.waiting.push(one);
        this.look();

        return one.promise;
    }

    release(name) {
        if (this.running.delete(name)) {
            void this.shareOut();
            this.look();
        }
    }

    releaseRun(run) {
        const left = this.waiting.filter((one) => one.run === run);
        this.waiting = this.waiting.filter((one) => one.run !== run);
        left.forEach((one) => one.reject(new Error('The run is over.')));
        [...this.running.values()]
            .filter((one) => one.run === run)
            .forEach(({ name }) => this.release(name));
    }

    look() {
        for (const next of [...this.waiting]) {
            const reason = reasonToWait({
                ...this.settings(),
                running: [...this.running.values()],
                next,
                docker: this.docker,
                host: this.host,
                lastStart: this.lastStart,
            });

            if (reason) {
                if (reason !== next.reason) {
                    next.reason = reason;
                }

                this.onChange(next);

                // The first in line keeps its place, or a large job would wait for ever behind small ones.
                this.waiting.filter((one) => one !== next).forEach((one) => {
                    one.reason = 'Waits for its turn.';
                    this.onChange(one);
                });

                return;
            }

            this.waiting = this.waiting.filter((one) => one !== next);
            next.reason = null;
            next.memoryNow = 0;
            next.peak = 0;
            this.running.set(next.name, next);
            this.lastStart = Date.now();
            this.onChange(next);
            next.resolve();
            void this.shareOut();
        }
    }

    /** Every few seconds: read, measure, slow down or speed up, and let in who fits. */
    async tick() {
        this.docker = this.readDocker();

        await Promise.all(
            [...this.running.values()].map(async (one) => {
                const memory = await this.usage(one.name).catch(() => null);

                if (memory) {
                    one.memoryNow = memory;
                    one.peak = Math.max(one.peak, memory);
                }
            }),
        );
        await this.shareOut();
        this.look();
    }

    processorsNow() {
        return processorsFor({
            cpus: this.cpus,
            share: this.settings().cpuShare,
            running: this.running.size,
            host: this.host,
        });
    }

    async shareOut() {
        const processors = this.processorsNow();

        if (processors === this.processors) {
            return;
        }

        this.processors = processors;
        await Promise.all(
            [...this.running.keys()].map((name) => this.limit(name, processors).catch(() => {})),
        );
    }

    /** The most memory any one container may take, so that a job which grows without end ends before Docker does. */
    memoryLimit() {
        return Math.floor(this.docker.memoryTotal - reserveOf(this.docker));
    }

    /** Why fewer jobs go than the budget allows, or null when it is the budget itself that holds them, or nothing. */
    holding() {
        const { jobs } = this.settings();
        const first = this.waiting[0];

        return first && (jobs === 'auto' || this.running.size < jobs) && Date.now() - this.lastStart >= SETTLE ? first.reason : null;
    }

    state() {
        const host = this.host && Date.now() - this.host.at < HOST_IS_KNOWN ? this.host : null;

        return {
            cpus: this.cpus,
            processorsEach: this.running.size ? this.processorsNow() : null,
            docker: this.docker,
            host: host && { ...host, isShort: isShort(host) },
            holding: this.holding(),
            running: this.running.size,
            waiting: this.waiting.length,
            memoryUsed: [...this.running.values()].reduce((sum, { memoryNow }) => sum + memoryNow, 0),
        };
    }
}
