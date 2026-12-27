import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockerReader, Governor, processorsFor, reasonToWait } from '../lib/governor.mjs';
import { heatOf, readMac } from '../lib/host.mjs';

const GB = 1024 ** 3;
const time = 1_000_000;
const docker = { memoryTotal: 8 * GB, memoryFree: 6 * GB, busy: 0.2 };
const host = { at: time, memoryFree: 0.5, pressure: 1, busy: 0.2, heat: 0, onBattery: false };
const one = { ports: [], memory: 1 * GB, peak: 0 };
const wait = (more = {}) =>
    reasonToWait({ jobs: 2, memoryShare: 0.75, running: [one], next: { memory: 1 * GB, ports: [] }, docker, host, time, ...more });

test('a second job may start when there is room, and a third is over the budget', () => {
    assert.equal(wait(), null);
    assert.match(wait({ running: [one, one] }), /2 jobs go at a time/);
    assert.match(wait({ jobs: 1 }), /One job goes at a time/);
    assert.equal(wait({ jobs: 4, running: [one, one, one] }), null);
    assert.equal(wait({ jobs: 'auto', running: [one, one, one] }), null);
});

test('heat holds back even the only job, and any number that was asked for', () => {
    assert.match(wait({ running: [], host: { ...host, heat: 2 } }), /hot/);
    assert.match(wait({ jobs: 8, host: { ...host, heat: 1 } }), /warm/);
    assert.equal(wait({ running: [], host: { ...host, heat: 1 } }), null);
});

test('memory is looked at as it is free now, not as it is in total', () => {
    assert.match(wait({ docker: { ...docker, memoryFree: 1.9 * GB } }), /needs about 1\.2 GB/);
    assert.match(wait({ running: [], docker: { ...docker, memoryFree: 0.5 * GB } }), /only 0\.5 GB/);
    assert.match(wait({ next: { memory: 5.5 * GB, ports: [] }, docker: { ...docker, memoryFree: 7.9 * GB } }), /budget/);
    assert.match(wait({ running: [], host: { ...host, pressure: 4 } }), /almost out of memory/);
});

test('the early warning of macOS counts only when little memory is really free', () => {
    const warned = (memoryFree, more = {}) => wait({ host: { ...host, pressure: 2, memoryFree }, ...more });

    assert.equal(warned(0.42), null);
    assert.equal(warned(0.25), null);
    assert.match(warned(0.24), /short of memory/);
    assert.match(warned(0.42, { jobs: 1 }), /One job goes at a time/);
    assert.match(warned(0.42, { running: [one, one] }), /2 jobs go at a time/);
    assert.match(warned(0.42, { docker: { ...docker, memoryFree: 1.9 * GB } }), /needs about/);
    assert.equal(wait({ host: { ...host, memoryFree: 0.21 } }), null);
    assert.match(wait({ host: { ...host, memoryFree: 0.19 } }), /short of memory/);
    assert.match(wait({ host: { ...host, pressure: 4 } }), /almost out of memory/);
});

test('a job that has never run here is taken to need more than nothing', () => {
    assert.match(wait({ next: { memory: null, ports: [] }, docker: { ...docker, memoryFree: 2 * GB } }), /needs about 1\.5 GB/);
});

test('busy processors, a port in use, and a job that just started make the next one wait', () => {
    assert.match(wait({ docker: { ...docker, busy: 0.95 } }), /processors are busy/);
    assert.match(wait({ host: { ...host, busy: 0.9 } }), /other work/);
    assert.match(wait({ running: [{ ...one, ports: ['3306'] }], next: { memory: 1, ports: ['3306'] } }), /port 3306/);
    assert.match(wait({ lastStart: time - 1_000 }), /last job/);
});

test('auto is careful when it does not know the computer, or runs on battery', () => {
    assert.match(wait({ jobs: 'auto', host: null }), /does not say/);
    assert.match(wait({ jobs: 'auto', host: { ...host, at: time - 60_000 } }), /does not say/);
    assert.match(wait({ jobs: 'auto', host: { ...host, onBattery: true } }), /battery/);
    assert.equal(wait({ jobs: 2, host: null }), null);
});

test('the processors are shared, and heat slows down what runs', () => {
    const share = (more) => processorsFor({ cpus: 10, share: 0.6, running: 1, host, time, ...more });

    assert.equal(share(), 6);
    assert.equal(share({ running: 3 }), 2);
    assert.equal(share({ host: { ...host, heat: 1 } }), 3.6);
    assert.equal(share({ host: { ...host, heat: 3 } }), 1.2);
    assert.equal(share({ running: 40 }), 0.5);
});

function governor(jobs) {
    const limits = [];
    const made = new Governor({
        cpus: 10,
        readDocker: () => docker,
        usage: async () => 2 * GB,
        limit: async (name, processors) => limits.push([name, processors]),
        settings: () => ({ jobs, cpuShare: 0.6, memoryShare: 0.75 }),
    });

    return { made, limits };
}

const facts = { ports: [], memory: 1 * GB, run: 1 };

test('the next job is let in when one is done, and keeps its place until then', async () => {
    const { made } = governor(1);
    const told = [];
    made.onChange = ({ name, reason }) => told.push([name, reason]);
    await made.admit('a', facts);
    let isIn = false;
    const second = made.admit('b', facts).then(() => (isIn = true));
    await made.tick();

    assert.equal(isIn, false);
    assert.equal(made.running.get('a').peak, 2 * GB);
    assert.deepEqual(told.at(-1), ['b', 'One job goes at a time.']);

    made.release('a');
    await second;
    assert.equal(isIn, true);
});

test('it says why fewer jobs go than the budget allows, and says nothing when the budget is reached', async () => {
    const { made } = governor(2);
    await made.admit('a', facts);
    made.lastStart = 0;
    made.host = { ...host, at: Date.now(), pressure: 2, memoryFree: 0.2 };
    void made.admit('b', facts);

    assert.match(made.state().holding, /short of memory/);
    assert.equal(made.state().host.isShort, true);

    // The same warning with half of the memory free: the second starts, and the third waits for the budget alone.
    made.host = { ...host, at: Date.now(), pressure: 2, memoryFree: 0.5 };
    await made.tick();
    void made.admit('c', facts);
    made.lastStart = 0;
    await made.tick();

    assert.deepEqual([...made.running.keys()], ['a', 'b']);
    assert.equal(made.state().host.isShort, false);
    assert.equal(made.state().holding, null);
});

test('a job that is stopped while it waits leaves the line', async () => {
    const { made } = governor(1);
    await made.admit('a', facts);
    const stop = new AbortController();
    const waiting = made.admit('b', facts, stop.signal);
    stop.abort();

    await assert.rejects(waiting, /stopped/);
    assert.equal(made.waiting.length, 0);
});

test('running jobs get less when the computer gets warm', async () => {
    const { made, limits } = governor(1);
    await made.admit('a', facts);
    made.host = { ...host, at: Date.now(), heat: 2 };
    await made.tick();

    assert.deepEqual(limits.at(-1), ['a', 2.1]);
});

test('Linux says how full and busy it is', () => {
    let stat = 'cpu  100 0 100 800 0 0 0 0\n';
    const read = dockerReader((path) => (path.endsWith('stat') ? stat : 'MemTotal: 1000 kB\nMemAvailable: 400 kB\n'));

    assert.deepEqual(read(), { memoryTotal: 1_024_000, memoryFree: 409_600, busy: null });
    stat = 'cpu  150 0 125 825 0 0 0 0\n';
    assert.equal(read().busy, 0.75);
});

test('macOS and Linux say how warm they are in the same steps', () => {
    assert.deepEqual(
        readMac({ heat: 'com.apple.system.thermalpressurelevel 2\n', memory: '46\n', pressure: '2\n', battery: "Now drawing from 'Battery Power'" }),
        { heat: 2, memoryFree: 0.46, pressure: 2, onBattery: true },
    );
    assert.deepEqual(readMac({ heat: '', memory: '', pressure: '', battery: '' }), { heat: 0, memoryFree: 1, pressure: 1, onBattery: false });
    assert.deepEqual([60, 86, 93, 99].map(heatOf), [0, 1, 2, 3]);
});

test('a job whose run is over gets no place any more', async () => {
    const { made } = governor(1);
    await assert.rejects(made.admit('late', facts, AbortSignal.abort()), /stopped/);
    assert.equal(made.running.size, 0);

    await made.admit('a', { ...facts, run: 1 });
    const waiting = made.admit('b', { ...facts, run: 2 });
    made.releaseRun(2);
    await assert.rejects(waiting, /over/);
    made.release('a');
    assert.equal(made.running.size, 0);
});
