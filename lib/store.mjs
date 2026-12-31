import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/* The local database: runs and the queue, their logs, settings, and what this program made in Docker. */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
    number INTEGER PRIMARY KEY,
    workflow TEXT NOT NULL,
    branch TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    status TEXT NOT NULL,
    conclusion TEXT,
    created_at INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_commit ON runs (head_sha);
CREATE TABLE IF NOT EXISTS lines (
    run INTEGER NOT NULL REFERENCES runs (number) ON DELETE CASCADE,
    job TEXT NOT NULL,
    step TEXT NOT NULL,
    n INTEGER NOT NULL,
    time INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (run, job, step, n)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS made (
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    run INTEGER NOT NULL,
    PRIMARY KEY (kind, name)
) WITHOUT ROWID;
`;

/** Whether a run has had its say about its commit. What a restart or a newer commit stopped has not. */
export const settles = ({ partial, conclusion, reason }) => !partial && (conclusion !== 'cancelled' || reason === 'cancelled by user');

export class Store {
    constructor(folder, keep = 200) {
        mkdirSync(folder, { recursive: true });
        this.folder = folder;
        this.keep = keep;
        this.database = new DatabaseSync(join(folder, 'local-actions.sqlite'));
        this.database.exec(
            'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;',
        );
        this.database.exec(SCHEMA);
        this.sql = Object.fromEntries(
            Object.entries({
                save: `INSERT INTO runs VALUES (:number, :workflow, :branch, :headSha, :status, :conclusion, :createdAt, :data)
                    ON CONFLICT (number) DO UPDATE SET status = excluded.status, conclusion = excluded.conclusion, data = excluded.data`,
                forget: 'DELETE FROM runs WHERE number = ?',
                addLine: 'INSERT OR REPLACE INTO lines VALUES (?, ?, ?, ?, ?, ?)',
                lines: 'SELECT time, text FROM lines WHERE run = ? AND job = ? AND step = ? AND n >= ? ORDER BY n LIMIT ?',
                count: 'SELECT COUNT(*) AS count FROM lines WHERE run = ? AND job = ? AND step = ?',
                get: 'SELECT value FROM settings WHERE name = ?',
                set: 'INSERT OR REPLACE INTO settings VALUES (?, ?)',
                addMade: 'INSERT OR REPLACE INTO made VALUES (?, ?, ?)',
                dropMade: 'DELETE FROM made WHERE kind = ? AND name = ?',
                made: 'SELECT kind, name, run FROM made',
            }).map(([name, text]) => [name, this.database.prepare(text)]),
        );
        this.runs = this.database
            .prepare('SELECT data FROM runs ORDER BY number DESC')
            .all()
            .map(({ data }) => JSON.parse(data));
    }

    get nextNumber() {
        return (this.runs[0]?.number ?? 0) + 1;
    }

    find(number) {
        return this.runs.find((run) => run.number === Number(number));
    }

    add(run) {
        this.runs.unshift(run);
        this.save(run);

        for (const old of this.runs.slice(this.keep)) {
            if (old.status === 'completed') {
                // Kept apart from the history, or catching up would run it again.
                if (settles(old)) {
                    this.set('dropped', [...this.setting('dropped', []), `${old.headSha} ${old.file}`].slice(-5000));
                }

                this.runs.splice(this.runs.indexOf(old), 1);
                this.sql.forget.run(old.number);
                rmSync(this.artifactFolder(old), { recursive: true, force: true });
            }
        }
    }

    save(run) {
        const { number, workflow, branch, headSha, status, conclusion, createdAt } = run;
        this.sql.save.run({
            number,
            workflow,
            branch,
            headSha,
            status,
            conclusion: conclusion ?? null,
            createdAt,
            data: JSON.stringify(run),
        });
    }

    artifactFolder(run) {
        return join(this.folder, 'artifacts', String(run.number));
    }

    addLines(run, job, step, from, lines) {
        this.database.exec('BEGIN');

        try {
            lines.forEach(({ time, text }, index) =>
                this.sql.addLine.run(run.number, job, step, from + index, time, text),
            );
            this.database.exec('COMMIT');
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }

    countLines(run, job, step) {
        return this.sql.count.get(run.number, job, step).count;
    }

    /** Lines from a place on, or the last ones. */
    readLines(run, job, step, { from, limit = 1_000_000 } = {}) {
        const first = from ?? Math.max(0, this.countLines(run, job, step) - limit);
        const lines = this.sql.lines
            .all(run.number, job, step, first, limit)
            .map(({ time, text }) => ({ time, text }));

        return { from: first, lines };
    }

    setting(name, fallback = null) {
        const row = this.sql.get.get(name);

        return row ? JSON.parse(row.value) : fallback;
    }

    set(name, value) {
        this.sql.set.run(name, JSON.stringify(value));
    }

    remember(kind, name, run) {
        this.sql.addMade.run(kind, name, run);
    }

    forget(kind, name) {
        this.sql.dropMade.run(kind, name);
    }

    made(run) {
        return this.sql.made.all().filter((one) => run === undefined || one.run === run);
    }

    close() {
        this.database.close();
    }
}
