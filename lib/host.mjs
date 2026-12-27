import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { cpus, freemem, platform, totalmem } from 'node:os';
import { promisify } from 'node:util';

/*
 * How this computer itself is doing. Docker Desktop is a computer inside the computer, which cannot feel the heat or
 * the memory pressure outside it, so this is read out here and told to the runner. None of it needs an administrator.
 */

const exec = promisify(execFile);
const say = (command, ...args) =>
    exec(command, args, { timeout: 4_000 }).then(
        ({ stdout }) => stdout,
        () => '',
    );

let before = null;

function busy() {
    const all = cpus().reduce(
        (sum, { times }) => {
            const total = Object.values(times).reduce((one, other) => one + other, 0);

            return { total: sum.total + total, idle: sum.idle + times.idle };
        },
        { total: 0, idle: 0 },
    );
    const part =
        before && all.total > before.total
            ? 1 - (all.idle - before.idle) / (all.total - before.total)
            : null;
    before = all;

    return part;
}

/** macOS says how hot it is in five words, from nominal to sleeping: 0 to 4. */
export function readMac({ heat, memory, pressure, battery }) {
    const number = (text, otherwise) => {
        const [, found] = /(\d+)\s*$/.exec(text.trim()) ?? [];

        return found === undefined ? otherwise : Number(found);
    };

    return {
        heat: Math.min(4, number(heat, 0)),
        memoryFree: number(memory, 100) / 100,
        // 1 is normal, 2 a warning, 4 critical.
        pressure: number(pressure, 1),
        onBattery: battery.includes("'Battery Power'"),
    };
}

/** Degrees of the hottest part, as the same steps that macOS has. */
export const heatOf = (degrees) => (degrees >= 98 ? 3 : degrees >= 92 ? 2 : degrees >= 85 ? 1 : 0);

function readLinux() {
    const file = (path) => {
        try {
            return readFileSync(path, 'utf8').trim();
        } catch {
            return '';
        }
    };
    const list = (path) => {
        try {
            return readdirSync(path);
        } catch {
            return [];
        }
    };
    const zones = list('/sys/class/thermal').filter((name) => name.startsWith('thermal_zone'));
    const degrees = zones.map((name) => Number(file(`/sys/class/thermal/${name}/temp`)) / 1000);
    const supplies = list('/sys/class/power_supply').map((name) => `/sys/class/power_supply/${name}`);
    const available = /MemAvailable:\s+(\d+)/.exec(file('/proc/meminfo'));

    return {
        heat: heatOf(Math.max(0, ...degrees)),
        memoryFree: available ? (Number(available[1]) * 1024) / totalmem() : freemem() / totalmem(),
        pressure: 1,
        onBattery: supplies.some((path) => file(`${path}/status`) === 'Discharging'),
    };
}

export async function readHost() {
    if (platform() !== 'darwin') {
        return { ...readLinux(), busy: busy() };
    }

    const [heat, memory, pressure, battery] = await Promise.all([
        say('/usr/bin/notifyutil', '-g', 'com.apple.system.thermalpressurelevel'),
        say('/usr/sbin/sysctl', '-n', 'kern.memorystatus_level'),
        say('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level'),
        say('/usr/bin/pmset', '-g', 'batt'),
    ]);

    return { ...readMac({ heat, memory, pressure, battery }), busy: busy() };
}

/**
 * Tells the runner every few seconds. Ends when there has been no runner for about two minutes (counted in tries, since
 * the clock jumps when a laptop wakes up), or when a newer one has taken over.
 */
export async function watchHost(url, { pause = 5_000, tries = 24, isCurrent = () => true } = {}) {
    let failed = 0;

    while (failed < tries && isCurrent()) {
        try {
            const response = await fetch(`${url}/api/host`, {
                method: 'POST',
                headers: { 'X-Local-Actions': '1', 'Content-Type': 'application/json' },
                body: JSON.stringify(await readHost()),
                signal: AbortSignal.timeout(5_000),
            });
            await response.arrayBuffer();
            failed = response.ok ? 0 : failed + 1;
        } catch {
            failed++;
        }

        await new Promise((resolve) => setTimeout(resolve, pause));
    }
}
