export function duration(from, to = Date.now()) {
    if (!from) {
        return '';
    }

    const seconds = Math.max(0, Math.round((to - from) / 1000));
    const minutes = Math.floor(seconds / 60);

    if (minutes >= 60) {
        return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    }

    return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function ago(time, now = Date.now()) {
    const minutes = Math.round((now - time) / 60_000);
    const words = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

    if (minutes < 1) {
        return 'just now';
    }

    if (minutes < 60) {
        return words.format(-minutes, 'minute');
    }

    return minutes < 1440
        ? words.format(-Math.round(minutes / 60), 'hour')
        : words.format(-Math.round(minutes / 1440), 'day');
}

/** How long a job, a step or a run took, or has taken so far. */
export function spent(thing) {
    return thing.startedAt && thing.conclusion !== 'skipped' && !thing.held
        ? duration(thing.startedAt, thing.completedAt ?? Date.now())
        : '';
}

export const size = (bytes) =>
    bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
