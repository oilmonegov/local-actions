import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { mostRuns } from '../public/say.js';
import { FOLDER } from './config.mjs';
import { removeMade } from './docker.mjs';
import { settles } from './store.mjs';
import { openArtifacts, ownAddress } from './artifacts.mjs';
import { containerName, openGate } from './gate.mjs';
import { markdown } from './report.mjs';
import { annotate, applyEntry, finishRun, newJob, typicalTimes, usualMemory } from './run.mjs';
import {
    eventByHand,
    eventFor,
    eventForPush,
    followsRun,
    pushesBetween,
    readPushed,
} from './triggers.mjs';
import { planJobs, prepareWorkflow, readWorkflow, withDependents, withNeeds, workflowNamed } from './workflow.mjs';

const exec = promisify(execFile);
const RESTARTED = 'stopped by a restart of Local Actions';
/** How often catching up looks, and how long a pull request has to be quiet for it. */
const CATCH_UP = 300_000;
const FOLDERS = ['.github/workflows/', `${FOLDER}/workflows/`];
/** The workflow that only shows our reports on GitHub. */
const REPORT_FILE = '.github/workflows/local-actions-report.yml';
const UBUNTU = ['24.04', '22.04', '20.04', '26.04'].flatMap((version) => [
    `ubuntu-${version}`,
    `ubuntu-${version}-arm`,
]);

/** Starts runs from the queue, each from a fresh clone of the exact commit. */
export class Runner extends EventEmitter {
    /**
     * @param {object} options
     * @param {string} options.repository the git folder, which we can only read
     * @param {object} options.config
     * @param {{id: string, repo: string}} options.instance
     * @param {object|null} options.remote where the repository is on GitHub
     * @param {string|null} options.secretsFile
     */
    constructor({ repository, data, config, instance, store, governor, remote, github, reporter, secretsFile, catchUpAfter = 0 }) {
        super();
        Object.assign(this, {
            repository, data, config, instance, store, governor, remote, github, reporter, secretsFile,
        });
        this.active = new Map();
        this.pushed = null;
        this.pulls = null;
        this.pullsSeen = new Map();
        /** What catching up has queued, so that it never does that twice. */
        this.caught = new Set();
        // "up" says what starts by itself only once the server answers. Catching up before that would go by the old choice.
        this.caughtAt = catchUpAfter && Date.now() - CATCH_UP + catchUpAfter;
        governor.onChange = (one) => this.showWaiting(one);
    }

    // What somebody chose on the screen goes before what the configuration says.

    get budget() {
        return {
            jobs: this.store.setting('jobs', this.config.jobs),
            cpuShare: this.store.setting('cpuShare', this.config.cpuShare),
            memoryShare: this.store.setting('memoryShare', this.config.memoryShare),
        };
    }

    get watch() {
        return this.store.setting('watch', this.config.watch);
    }

    get paused() {
        return this.store.setting('paused', false);
    }

    async git(...args) {
        // Names that are not ASCII come as they are, or no pattern of a workflow would match them.
        const { stdout } = await exec('git', ['-c', 'core.quotePath=false', ...args], { maxBuffer: 50 * 1024 * 1024 });

        return stdout.trim();
    }

    repo(...args) {
        return this.git('--git-dir', this.repository, ...args);
    }

    has(ref) {
        return this.repo('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).catch(() => null);
    }

    async defaultBranch() {
        if (this.config.defaultBranch) {
            return this.config.defaultBranch;
        }

        const head = await this.repo('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').catch(() => '');

        if (head) {
            return head.replace(/^origin\//, '');
        }

        for (const name of ['main', 'master', 'trunk', 'develop']) {
            if ((await this.has(`refs/remotes/origin/${name}`)) || (await this.has(`refs/heads/${name}`))) {
                return name;
            }
        }

        return this.repo('symbolic-ref', '--short', 'HEAD');
    }

    /** The newest commit of a branch that we know of here: as pushed, or as it is here when it was never pushed. */
    async tipOf(branch) {
        return (await this.has(`refs/remotes/origin/${branch}`)) ?? (await this.has(`refs/heads/${branch}`));
    }

    /** After a restart, whatever was running has lost its program. What waited in the queue still waits. */
    async recover() {
        await removeMade(this.store);
        rmSync(join(this.data, 'work'), { recursive: true, force: true });

        for (const run of this.store.runs) {
            if (run.status === 'in_progress') {
                run.reason ??= RESTARTED;
                finishRun(run, { cancelled: true });
                annotate(run, { level: 'error', message: 'Local Actions was restarted during this run.' });
                this.store.save(run);
                this.report(run);
            }
        }
    }

    /** Reports that did not arrive are sent again, a few times: the network was away, or the commit not yet pushed. */
    retryReports() {
        const seen = new Set();

        for (const run of this.store.runs) {
            const key = `${run.headSha} ${run.file}`;
            const isNewest = !seen.has(key);
            seen.add(key);

            if (isNewest && run.report?.state === 'failed' && (run.report.tries ?? 1) < 10 && Date.now() - run.report.at < 3_600_000) {
                this.report(run);
            }
        }
    }

    // ---------------------------------------------------------------- What starts a run

    async workflowsAt(commit) {
        const files = (await this.repo('ls-tree', '--name-only', commit, ...FOLDERS))
            .split('\n')
            .filter((file) => /\.ya?ml$/.test(file) && file !== REPORT_FILE);

        return Promise.all(
            files.map(async (file) => {
                const source = await this.repo('show', `${commit}:${file}`);

                try {
                    return { file, source, ...readWorkflow(source, file) };
                } catch (error) {
                    return { file, source, name: file, on: {}, jobs: {}, problem: error.message };
                }
            }),
        );
    }

    /** The files that changed, as GitHub counts them, or null when we cannot tell. */
    async filesOf({ sha, before, base }) {
        const range = base ? `${base}...${sha}` : before ? `${before}..${sha}` : null;

        return range
            ? this.repo('diff', '--name-only', range).then(
                  (text) => text.split('\n').filter(Boolean),
                  () => null,
              )
            : null;
    }

    /** The workflows that a push of this commit starts. */
    async startedBy({ branch, sha, before, base }) {
        const defaultBranch = await this.defaultBranch();
        const target = base ?? defaultBranch;
        const targetTip = branch === target ? null : await this.tipOf(target);
        const files = await this.filesOf({ sha, before, base: targetTip });

        return (await this.workflowsAt(sha))
            .map((workflow) => ({
                workflow,
                // One that cannot be read becomes a failed run, or its checks would be missed by nobody.
                event: workflow.problem ? 'push' : eventForPush(workflow, { branch, defaultBranch: target, files }),
            }))
            .filter(({ event }) => event);
    }

    /** Whether open pull requests are watched: alone as "pulls", or with named branches as ["pulls", "main"]. */
    get watchesPulls() {
        const { watch } = this;

        return watch === 'pulls' || (Array.isArray(watch) && watch.includes('pulls'));
    }

    wants(branch) {
        const { watch } = this;

        // "pulls" in a list asks for pull requests, so it is not the name of a branch.
        return watch === 'all' || (Array.isArray(watch) && branch !== 'pulls' && watch.includes(branch));
    }

    async look() {
        // What is asked by hand from here on overlaps with this look.
        const since = this.store.nextNumber;
        const now = readPushed(
            await this.repo('for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes/origin'),
        );
        const pushes = this.pushed ? pushesBetween(this.pushed, now) : [];
        this.pushed = now;

        // GitHub may be away. The pushes are only seen once, so they are handled all the same.
        if (this.watchesPulls) {
            await this.lookAtPulls(since).catch((error) => console.error(error.message));
        }

        for (const push of pushes.filter(({ branch }) => this.watch !== 'pulls' && this.wants(branch))) {
            // What goes wrong with one push must not lose the others: they are only seen once.
            try {
                if (await this.isFromHere(push)) {
                    await this.onPush(push, since);
                }
            } catch (error) {
                console.error(`${push.branch}: ${error.message}`);
            }
        }

        // Last, so that what the watcher has just queued is there to be found.
        await this.catchUp().catch((error) => console.error(error.message));
    }

    /** Now and then: queues what open pull requests still miss, for the pushes that came while nobody looked. */
    async catchUp() {
        if (!this.github || !this.watch || Date.now() - (this.caughtAt ?? 0) < CATCH_UP) {
            return;
        }

        this.caughtAt = Date.now();

        for (const pull of await this.github.openPulls()) {
            await this.catchUpWith(pull).catch((error) => console.error(`Pull request ${pull.number}: ${error.message}`));
        }
    }

    async catchUpWith({ number, draft, branch, sha, base, isFork, updated_at }) {
        // A fresh one may still be changing, and the watcher sees to it.
        if (draft || isFork || Date.now() - Date.parse(updated_at) < CATCH_UP || !(await this.has(sha))) {
            return;
        }

        if (!this.watchesPulls && !(this.wants(branch) && (await this.isFromHere({ branch, sha })))) {
            return;
        }

        if (branch !== (await this.defaultBranch()) && (await this.isIn(sha, base))) {
            return;
        }

        const started = await this.startedBy({ branch, sha, base });
        const expected = started.map(({ workflow }) => workflow.file);

        for (const { workflow, event } of started) {
            await this.oneAtATime(async () => {
                const key = `${sha} ${workflow.file}`;
                // What a person cancelled stays cancelled. What a restart or a newer commit stopped is still missing.
                const isThere = this.store.runs.some(
                    (run) =>
                        run.headSha === sha &&
                        run.file === workflow.file &&
                        settles(run),
                );

                if (isThere || this.caught.has(key) || this.store.setting('dropped', []).includes(key)) {
                    return;
                }

                await this.request({ branch, sha, base, pull: number, workflow, event, expected, keepNewer: true });
                this.caught.add(key);
                this.pullsSeen.set(number, sha);
            });
        }
    }

    /**
     * "git fetch" moves the same refs as "git push" does. It brings the branches of others, which nobody here asked to
     * run. The default branch, and branches that somebody named, are checked however they came.
     */
    async isFromHere({ branch, sha }) {
        if (Array.isArray(this.watch) || branch === (await this.defaultBranch())) {
            return true;
        }

        const last = await this.repo('reflog', 'show', '-1', '--format=%gs', `refs/remotes/origin/${branch}`).catch(() => '');

        return last ? last === 'update by push' : (await this.has(`refs/heads/${branch}`)) === sha;
    }

    /** Asks GitHub once a minute which pull requests are open, and checks each new state of one. */
    async lookAtPulls(since) {
        if (!this.github || Date.now() - (this.pullsAsked ?? 0) < 60_000) {
            return;
        }

        this.pullsAsked = Date.now();
        const isFirst = this.pulls === null;
        this.pulls = await this.github.openPulls();

        for (const { number, branch, sha, base, isFork } of this.pulls) {
            const before = this.pullsSeen.get(number);

            // A commit that is not here yet comes with the next "git fetch", and a fork's is somebody else's code.
            if (before === sha || isFork || !(await this.has(sha))) {
                continue;
            }

            this.pullsSeen.set(number, sha);

            if (!isFirst) {
                await this.onPush({ branch, sha, before, base, pull: number }, since).catch((error) =>
                    console.error(`Pull request ${number}: ${error.message}`),
                );
            }
        }
    }

    /** With GitHub at hand, we know whether a branch has a pull request, and where that goes. */
    async withPull(push, defaultBranch) {
        if (!this.github || push.base || push.branch === defaultBranch) {
            return push;
        }

        const pulls = await this.github.openPulls().catch(() => []);
        const pull = pulls.find(({ branch, isFork }) => branch === push.branch && !isFork);

        return pull ? { ...push, base: pull.base, pull: pull.number } : push;
    }

    async onPush(given, since = this.store.nextNumber) {
        const defaultBranch = await this.defaultBranch();
        const push = await this.withPull(given, defaultBranch);

        // A branch that the default one already holds has nothing left to check.
        if (push.branch !== defaultBranch && (await this.isIn(push.sha, push.base ?? defaultBranch))) {
            return;
        }

        const started = await this.startedBy(push);
        const expected = started.map(({ workflow }) => workflow.file);

        for (const { workflow, event } of started) {
            const baseSha = event === 'pull_request' ? await this.tipOf(push.base ?? defaultBranch) : null;

            await this.oneAtATime(async () => {
                // Somebody asked for it by hand while we were getting here.
                const meanwhile = this.store.runs.find(
                    (run) =>
                        run.number >= since &&
                        run.headSha === push.sha &&
                        run.branch === push.branch &&
                        run.file === workflow.file &&
                        !run.partial &&
                        run.conclusion !== 'cancelled',
                );
                const same = this.store.runs.find(
                    (run) =>
                        run.headSha === push.sha &&
                        run.file === workflow.file &&
                        run.event === event &&
                        !run.partial &&
                        (event !== 'pull_request' || run.baseSha === baseSha),
                );
                // It was checked here before the push, so there is only the result to tell.
                const known = meanwhile ?? (same && (same.status !== 'completed' || same.conclusion === 'success') ? same : null);

                if (known) {
                    known.expected = expected;
                    this.report(known);
                } else {
                    await this.request({ ...push, workflow, event, expected });
                }
            });
        }
    }

    /**
     * From the look for a run until its place in the store, only one at a time: two who ask at once would both find
     * nothing, and both make one.
     */
    oneAtATime(work) {
        const done = (this.turn ?? Promise.resolve()).then(work);
        this.turn = done.catch(() => {});

        return done;
    }

    isIn(sha, branch) {
        return this.tipOf(branch).then((tip) => (tip ? this.isBefore(sha, tip) : false));
    }

    isBefore(sha, other) {
        return this.repo('merge-base', '--is-ancestor', sha, other).then(() => true, () => false);
    }

    /** The commit that is meant when a branch or a pull request is asked for by hand, or why there is none. */
    async commitByHand({ branch, pull }) {
        const found = pull ? await this.findPull(pull) : null;

        if (found?.isFork) {
            throw new Error('This pull request comes from a fork. Fetch it into a branch, read it, and run that branch.');
        }

        const name = found?.branch ?? branch;
        const sha = found
            ? await this.has(found.sha)
            : ((await this.has(`refs/heads/${name}`)) ?? (await this.has(`refs/remotes/origin/${name}`)));

        if (!sha) {
            throw new Error(
                found
                    ? 'The newest commit of this pull request is not here yet. Run "git fetch" first.'
                    : `There is no branch "${name}" here.`,
            );
        }

        return { name, sha, base: found?.base };
    }

    /** Why a branch has no workflow of this name. When its base has one, merging that in brings it. */
    async whyMissing(file, { name, base, workflows }) {
        const tip = name === base ? null : await this.tipOf(base);
        const there = tip && workflowNamed(await this.workflowsAt(tip), file);

        return there
            ? `"${name}" has no ${there.file}. Merge "${base}" into it.`
            : `There is no such workflow: "${name}" has no ${file}. It has: ${workflows.map((one) => one.file).join(', ') || 'none'}.`;
    }

    /**
     * Somebody asked: a branch or a pull request, with one workflow of it or with all that a push would start.
     * With "ifMissing", a workflow that has a run at this commit, one that was not cancelled, gets no new one.
     */
    async requestByHand({ branch, pull, file, jobs, ifMissing }) {
        const { name, sha, base } = await this.commitByHand({ branch, pull });
        const defaultBranch = await this.defaultBranch();
        const isDefault = name === defaultBranch;
        let chosen;

        if (file) {
            const workflows = await this.workflowsAt(sha);
            const workflow = workflowNamed(workflows, file);

            if (!workflow) {
                throw new Error(await this.whyMissing(file, { name, base: base ?? defaultBranch, workflows }));
            }

            chosen = [{ workflow, event: eventByHand(workflow, isDefault) }];
        } else {
            // By hand means now: what only depends on the changed files runs too.
            chosen = (await this.workflowsAt(sha)).flatMap((workflow) => {
                const event = eventForPush(workflow, {
                    branch: name,
                    defaultBranch: base ?? defaultBranch,
                    files: null,
                });

                return event || workflow.problem ? [{ workflow, event: event ?? 'push' }] : [];
            });
        }

        if (!chosen.length) {
            throw new Error(`No workflow starts for a push to "${name}". Choose one by name.`);
        }

        const runs = [];

        for (const { workflow, event } of chosen) {
            await this.oneAtATime(async () => {
                if (ifMissing) {
                    // Any run of this commit counts, however it started, and also a failed one.
                    const found = this.store.runs.find(
                        (run) => run.headSha === sha && run.file === workflow.file && !run.partial && run.conclusion !== 'cancelled',
                    );

                    if (found) {
                        runs.push({ ...found, already: true });

                        return;
                    }
                }

                // Asked twice, for example because the first who asked stopped waiting: the run that goes on answers both.
                const same =
                    !jobs?.length &&
                    this.store.runs.find(
                        (run) => run.status !== 'completed' && run.headSha === sha && run.branch === name && run.file === workflow.file && run.event === event && run.pull === (pull ?? run.pull) && !run.partial,
                    );

                runs.push(same || (await this.request({ branch: name, sha, base, pull, workflow, event, jobs, expected: file ? null : chosen.map((one) => one.workflow.file) })));
            });
        }

        return runs;
    }

    async findPull(number) {
        if (!this.github) {
            throw new Error('Start with "local-actions up --github" to run pull requests by their number.');
        }

        return this.github.pull(number);
    }

    /** Puts a run in the queue. As on GitHub, a newer commit of the same branch cancels the run of the one before. */
    async request({ branch, sha, before, base, pull, event, workflow, jobs, attemptOf, partial, after, expected, keepNewer }) {
        const target = base ?? (await this.defaultBranch());
        const parent = await this.has(`${sha}~1`);
        const baseSha = event === 'pull_request' ? await this.tipOf(target) : (before ?? parent ?? sha);
        const run = {
            number: this.store.nextNumber,
            workflow: workflow.name,
            file: workflow.file,
            event,
            branch,
            base: event === 'pull_request' ? target : null,
            /** Where the branch goes, also for a workflow that only looks at the push. */
            target,
            before: before ?? null,
            /** The workflows that this commit starts: all of them have to pass. */
            expected: expected ?? this.store.runs.find((one) => one.headSha === sha && one.expected)?.expected ?? null,
            pull: pull ?? null,
            title: await this.repo('log', '-1', '--format=%s', sha),
            author: await this.repo('log', '-1', '--format=%an', sha),
            headSha: sha,
            baseSha: baseSha ?? sha,
            only: null,
            partial: Boolean(partial || (jobs?.length && !attemptOf)),
            attemptOf: attemptOf ?? null,
            after: after ?? null,
            inputs: Object.fromEntries(
                Object.entries(workflow.on.workflow_dispatch?.inputs ?? {}).map(([name, input]) => [
                    name,
                    input?.default ?? '',
                ]),
            ),
            status: 'queued',
            conclusion: null,
            place: Date.now(),
            createdAt: Date.now(),
            startedAt: null,
            completedAt: null,
            jobs: [],
            annotations: [],
            artifacts: [],
            report: null,
        };

        const planned = workflow.problem ? [] : await this.plan(workflow, sha).catch((error) => error);
        const problem = workflow.problem ?? (planned instanceof Error ? planned.message : null);

        if (problem) {
            annotate(run, { level: 'error', message: `${workflow.file} cannot be read: ${problem}` });
            finishRun(run, { exitCode: 1 });
        } else {
            run.only = jobs?.length ? withNeeds(workflow.jobs, jobs) : null;

            if (run.only && !run.only.length) {
                throw new Error(`"${workflow.name}" has no such job.`);
            }

            run.jobs = planned
                .filter(({ jobId, caller }) => !run.only || run.only.includes(caller ?? jobId))
                .map(newJob);
        }

        // ponytail: any Docker action in the commit counts, used by this workflow or not.
        run.builds = await this.repo('grep', '-qiE', `using: *['"]?docker`, sha, '--', 'action.yml', 'action.yaml', '*/action.yml', '*/action.yaml').then(
            () => true,
            () => false,
        );

        for (const older of [...this.store.runs]) {
            // Looking at an old commit again says nothing about the newest one.
            if (
                !attemptOf &&
                older.status !== 'completed' &&
                older.branch === branch &&
                older.file === workflow.file &&
                older.headSha !== sha &&
                // Catching up may be behind: a commit that was checked here before its push is left to run.
                (!keepNewer || (await this.isBefore(older.headSha, sha)))
            ) {
                await this.cancel(older, `superseded by run ${run.number}`);
            }
        }

        this.store.add(run);
        this.changed(run, true);
        this.report(run);
        this.next();

        return run;
    }

    async plan(workflow, sha) {
        const called = new Map();
        const readAll = async ({ jobs }) => {
            for (const { uses } of Object.values(jobs)) {
                const path = String(uses ?? '').startsWith('./') ? String(uses).slice(2) : null;

                if (path && !called.has(path)) {
                    called.set(path, null);
                    const source = await this.repo('show', `${sha}:${path}`).catch(() => null);

                    if (source) {
                        try {
                            called.set(path, readWorkflow(source, path));
                        } catch (error) {
                            throw new Error(`${path}, which it calls: ${error.message}`);
                        }

                        await readAll(called.get(path));
                    }
                }
            }
        };
        await readAll(workflow);

        return planJobs(workflow, (path) => called.get(path) ?? null);
    }

    async rerun(run, failedOnly) {
        const workflow = (await this.workflowsAt(run.headSha)).find(({ file }) => file === run.file);

        if (!workflow) {
            throw new Error('The commit of this run is no longer here.');
        }

        const failed = run.jobs
            .filter(({ conclusion }) => !['success', 'skipped'].includes(conclusion))
            .map(({ caller, jobId }) => caller ?? jobId);

        return this.request({
            branch: run.branch,
            sha: run.headSha,
            before: run.event === 'pull_request' ? undefined : run.baseSha,
            base: run.target ?? run.base ?? undefined,
            expected: run.expected,
            pull: run.pull,
            event: run.event,
            after: run.after,
            workflow,
            jobs: failedOnly && failed.length ? withDependents(workflow.jobs, failed) : (run.only ?? undefined),
            attemptOf: run.attemptOf ?? run.number,
            partial: run.partial,
        });
    }

    // ---------------------------------------------------------------- The queue

    get queue() {
        return this.store.runs
            .filter(({ status }) => status === 'queued')
            .sort((one, other) => one.place - other.place || one.number - other.number);
    }

    pause(isPaused) {
        this.store.set('paused', isPaused);
        this.next();
    }

    moveToFront(run) {
        run.place = Math.min(...this.queue.map(({ place }) => place)) - 1;
        this.changed(run, true);
    }

    next() {
        if (this.paused || this.stopping) {
            return;
        }

        // Which of their jobs go is still for the governor to say.
        const most = mostRuns(this.budget.jobs);

        for (const run of this.queue) {
            if (this.active.size >= most) {
                return;
            }

            // A deploy must not overlap with the one it replaces, and a cancelled run takes a while to stop.
            // act names the image of a local Docker action by its path alone, so one run would get the other's code.
            if (![...this.active.values()].some((one) => one.run.file === run.file && (one.run.branch === run.branch || one.run.builds || run.builds))) {
                void this.carryOut(run);
            }
        }
    }

    async carryOut(run) {
        const current = { run, program: null, gate: null, artifacts: null, cancelled: false };
        this.active.set(run.number, current);
        run.status = 'in_progress';
        run.startedAt = Date.now();
        this.changed(run);
        this.report(run);
        let exitCode = 1;

        try {
            exitCode = await this.start(current);
        } catch (error) {
            annotate(run, { level: 'error', message: error.message });
        }

        this.governor.releaseRun(run.number);
        current.gate?.close();
        current.artifacts?.close();
        current.artifacts?.closeAllConnections();
        await removeMade(this.store, run.number).catch((error) => console.error(error.message));
        rmSync(this.workFolder(run), { recursive: true, force: true });
        run.artifacts = this.artifactsOf(run);
        finishRun(run, { cancelled: current.cancelled, exitCode });
        this.active.delete(run.number);
        this.changed(run, true);
        this.report(run);
        this.next();

        if (run.event === 'push' && run.conclusion !== 'cancelled') {
            await this.startFollowers(run).catch((error) => console.error(error.message));
        }
    }

    async startFollowers(run) {
        const after = { workflow: run.workflow, conclusion: run.conclusion, event: run.event };

        for (const workflow of await this.workflowsAt(run.headSha)) {
            if (followsRun(workflow, run)) {
                await this.request({ branch: run.branch, sha: run.headSha, event: 'workflow_run', workflow, after });
            }
        }
    }

    // ---------------------------------------------------------------- One run

    workFolder(run) {
        return join(this.data, 'work', String(run.number));
    }

    artifactsOf(run) {
        try {
            return readdirSync(this.store.artifactFolder(run), { recursive: true })
                .map(String)
                .filter((name) => name.endsWith('.zip'));
        } catch {
            return [];
        }
    }

    /** A fresh clone. A pull request is checked merged into its base, as GitHub does it. */
    async checkOut(run) {
        const folder = join(this.workFolder(run), this.instance.repo);
        rmSync(this.workFolder(run), { recursive: true, force: true });
        mkdirSync(this.workFolder(run), { recursive: true });

        if (await this.repo('config', '--get', 'extensions.partialClone').catch(() => '')) {
            throw new Error('This repository is a partial clone (made with --filter), so not all of it is here. Run "git fetch --refetch --no-filter" first, then "git config --unset extensions.partialClone".');
        }

        await this.git('clone', '--quiet', '--no-checkout', '--no-local', this.repository, folder);
        const inside = (...args) => this.git('-C', folder, ...args);
        await inside('fetch', '--quiet', 'origin', run.baseSha, run.headSha);

        // So that github.repository is right. Any login in the address stays behind.
        if (this.remote) {
            await inside('remote', 'set-url', 'origin', this.remote.web);
        }

        if (run.event !== 'pull_request') {
            await inside('checkout', '--quiet', '-B', run.branch, run.headSha);

            return folder;
        }

        await inside('checkout', '--quiet', '--detach', run.baseSha);
        await inside(
            '-c', 'user.name=Local Actions',
            '-c', 'user.email=local-actions@localhost',
            'merge', '--quiet', '--no-ff', '-m', `Merge ${run.headSha} into ${run.baseSha}`, run.headSha,
        ).catch(() => {
            throw new Error(`This branch cannot be merged into ${run.base}: there are conflicts.`);
        });

        return folder;
    }

    async start(current) {
        const { run } = current;
        const folder = await this.checkOut(run);
        const work = this.workFolder(run);
        const eventPath = join(work, 'event.json');
        const workflowPath = join(work, basename(run.file));
        run.actName = `${this.instance.id} ${run.number} ${run.workflow}`;
        writeFileSync(eventPath, JSON.stringify(eventFor(run, await this.defaultBranch(), this.remote?.repository)));
        writeFileSync(
            workflowPath,
            prepareWorkflow(await this.repo('show', `${run.headSha}:${run.file}`), {
                runName: run.actName,
                name: run.workflow,
                only: run.only,
            }),
        );
        mkdirSync(this.store.artifactFolder(run), { recursive: true });

        const socket = join('/tmp', `local-actions-${run.number}.sock`);
        current.gate = await openGate({
            path: socket,
            run: run.number,
            instance: this.instance.id,
            caches: Object.fromEntries(
                Object.entries(this.config.caches).map(([name, path]) => [
                    path,
                    `local-actions-${this.instance.id}-cache-${name}`,
                ]),
            ),
            governor: this.governor,
            store: this.store,
            factsOf: (name) => {
                const job = this.jobOf(run, name);

                return {
                    ports: job?.ports ?? [],
                    memory: job ? usualMemory(this.store.runs, run.workflow, job.jobId) : null,
                };
            },
        });

        const [address, port] = [ownAddress(), 20_000 + (run.number % 10_000)];
        current.artifacts = await openArtifacts({ address, port });

        return current.cancelled ? 1 : this.act(current, { folder, eventPath, workflowPath, socket, artifacts: { address, port } });
    }

    /** The job that a container is for. Its name is made from the one act gives the job. */
    jobOf(run, container) {
        return run.jobs.find(({ actName }) => actName && containerName('act', actName) === container);
    }

    images(run) {
        const { image, platforms } = this.config;
        const labels = new Set(['ubuntu-latest', 'self-hosted', 'linux', ...UBUNTU]);

        for (const label of run.jobs.flatMap(({ runsOn }) => runsOn ?? [])) {
            if (!label.includes('${{') && !/^(macos|windows)/i.test(label)) {
                labels.add(label);
            }
        }

        return Object.entries({
            ...Object.fromEntries([...labels].map((label) => [label, image])),
            ...platforms,
        }).flatMap(([label, own]) => ['--platform', `${label}=${own}`]);
    }

    act(current, { folder, eventPath, workflowPath, socket, artifacts }) {
        const { run } = current;
        // act reads .actrc, .env, .secrets, .vars and .input where it stands. There are none here, so that a repository
        // cannot change how it is checked, or hand a job what GitHub would not.
        const nowhere = join(this.workFolder(run), 'nowhere');
        const none = join(nowhere, 'none');
        mkdirSync(nowhere, { recursive: true });
        writeFileSync(none, '');
        // Where act keeps the actions it fetched. Two running runs never share a folder, and a free one is used again.
        const named = createHash('sha256').update(run.file).digest('hex').slice(0, 12);
        const taken = new Set([...this.active.values()].map((one) => one.actions));
        let actions = named;

        for (let next = 2; taken.has(actions); next++) {
            actions = `${named}-${next}`;
        }

        current.actions = actions;
        const program = spawn(
            'act',
            [
                run.event,
                '--directory', folder,
                '--workflows', workflowPath,
                '--eventpath', eventPath,
                '--json',
                '--rm',
                '--pull=false',
                ...this.images(run),
                // The gate decides how many go at once, because act does not count the jobs of a matrix.
                '--concurrent-jobs', '64',
                '--action-cache-path', join(this.data, 'actions', actions),
                '--cache-server-path', join(this.data, 'cache'),
                '--artifact-server-path', this.store.artifactFolder(run),
                // The same port at two addresses: act answers here alone, and the jobs go through ours.
                '--artifact-server-addr', '127.0.0.1',
                '--artifact-server-port', String(artifacts.port),
                // The jobs never get Docker itself.
                '--container-daemon-socket', '-',
                '--container-options-policy', 'restrict',
                '--env-file', none,
                '--var-file', none,
                '--input-file', none,
                '--secret-file', this.secretsFile && existsSync(this.secretsFile) ? this.secretsFile : none,
            ],
            {
                cwd: nowhere,
                env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: `unix://${socket}`, ACTIONS_RUNTIME_URL: `http://${artifacts.address}:${artifacts.port}/` },
            },
        );
        current.program = program;
        createInterface({ input: program.stdout }).on('line', (line) => this.read(run, line));
        createInterface({ input: program.stderr }).on('line', (line) => this.readProblem(run, line));

        return new Promise((resolve, reject) => {
            program.on('error', reject);
            // act answers 1 when a job failed, which the job itself says already.
            program.on('close', (code) => resolve(code ?? 137));
        });
    }

    read(run, line) {
        let entry;

        try {
            entry = JSON.parse(line);
        } catch {
            return;
        }

        if (process.env.LOCAL_ACTIONS_DEBUG) {
            console.log(line);
        }

        const added = applyEntry(run, entry);

        // Its place is free, also when it broke before it had a container that could be removed.
        if (entry.jobResult) {
            run.jobs
                .filter(({ status, actName }) => status === 'completed' && actName)
                .forEach(({ actName }) => this.governor.release(containerName('act', actName)));
        }

        if (added) {
            const time = Date.parse(entry.time) || Date.now();
            const lines = added.text.split('\n').map((text) => ({ time, text }));
            const from = added.step.lines;
            this.store.addLines(run, added.job.id, added.step.key, from, lines);
            added.step.lines += lines.length;
            this.emit('log', { run: run.number, job: added.job.id, step: added.step.key, from, lines });
        } else if (!entry.jobID && ['error', 'fatal'].includes(entry.level) && !run.cancelling) {
            this.addProblem(run, entry.msg);
        }

        this.changed(run);
    }

    /** What act says outside any job is only worth showing when it is a problem. */
    readProblem(run, line) {
        const entry = (() => {
            try {
                return JSON.parse(line);
            } catch {
                return { level: /^(Error|panic|fatal)/i.test(line) ? 'error' : 'info', msg: line };
            }
        })();

        if (['error', 'fatal'].includes(entry.level) && !run.cancelling) {
            this.addProblem(run, entry.msg);
            this.changed(run);
        }
    }

    addProblem(run, message) {
        const text = String(message).replace(/^Error: /, '');

        // The job says this itself, with its log.
        if (!/^Job '.*' failed$/.test(text) && !run.annotations.some((one) => one.message === text)) {
            annotate(run, { level: 'error', message: text });
        }
    }

    /** Shows on the job why it waits, or that it no longer does. */
    showWaiting({ name, run: number, reason }) {
        const run = this.active.get(number)?.run;
        const job = run && this.jobOf(run, name);

        if (job && job.status !== 'completed' && job.held !== reason) {
            if (!reason) {
                job.startedAt = Date.now();
                job.steps[0].startedAt = Date.now();
            }

            job.held = reason;
            this.changed(run);
        }
    }

    keepPeaks() {
        for (const { name, run: number, peak } of this.governor.running.values()) {
            const run = this.active.get(number)?.run;
            const job = run && this.jobOf(run, name);

            if (job && peak > (job.peakMemory ?? 0)) {
                job.peakMemory = peak;
            }
        }
    }

    containersOf(name) {
        const { run } = this.governor.running.get(name) ?? {};

        return this.active.get(run)?.gate?.containersOf(name) ?? [];
    }

    /** The first reason stays: what stops a run that is already stopping changes nothing. */
    async cancel(run, reason) {
        const current = this.active.get(run.number);

        if (!current) {
            if (run.status === 'queued') {
                run.reason ??= reason;
                finishRun(run, { cancelled: true });
                this.changed(run, true);
                this.report(run);
            }

            return;
        }

        current.cancelled = true;
        run.cancelling = true;
        run.reason ??= reason;
        this.changed(run);
        current.program?.kill('SIGINT');
        setTimeout(() => current.program?.kill('SIGKILL'), 20_000).unref();
    }

    async stop() {
        this.stopping = true;
        const all = [...this.active.values()];
        await Promise.all(all.map(({ run }) => this.cancel(run, RESTARTED)));

        for (let waited = 0; this.active.size && waited < 12_000; waited += 200) {
            await new Promise((resolve) => setTimeout(resolve, 200));
        }

        // GitHub should not go on saying that something runs. But it may be away, and Docker does not wait for ever.
        await Promise.race([this.sending, new Promise((resolve) => setTimeout(resolve, 2_500))]);
    }

    // ---------------------------------------------------------------- Telling others

    /** One report after the other, so that an old state never arrives after a new one. */
    report(run, isAsked = false) {
        if (!this.reporter || run.partial || (!isAsked && !this.store.setting('report', true))) {
            return this.sending;
        }

        this.sending = (this.sending ?? Promise.resolve()).then(async () => {
            try {
                const files = run.expected ?? (await this.expectedFor(run));
                const url = await this.reporter.send(run, files.length ? files : [run.file]);
                run.report = { state: 'sent', url, at: Date.now() };
            } catch (error) {
                run.report = { state: 'failed', message: error.message, at: Date.now(), tries: (run.report?.tries ?? 0) + 1 };
            }

            this.changed(run);
        });

        return this.sending;
    }

    async expectedFor({ branch, headSha: sha, target, base, before }) {
        const started = await this.startedBy({ branch, sha, base: target ?? base ?? undefined, before: before ?? undefined });

        return started.map(({ workflow }) => workflow.file);
    }

    /** What a report of this run says, also when nothing is sent. */
    textOf(run) {
        return markdown(run, (job, step, limit) =>
            this.store.readLines(run, job.id, step.key, { limit }).lines.map(({ text }) => text),
        );
    }

    typical(run) {
        return typicalTimes(this.store.runs.filter((other) => other !== run), run.workflow);
    }

    /** Saved and shown a few times a second at most, also when a job never stops writing. */
    changed(run, now = false) {
        if (run.timer && !now) {
            return;
        }

        clearTimeout(run.timer);
        Object.defineProperty(run, 'timer', {
            configurable: true,
            enumerable: false,
            writable: true,
            value: setTimeout(() => {
                run.timer = null;

                if (this.store.find(run.number) === run) {
                    this.store.save(run);
                    this.emit('run', run);
                }
            }, now ? 0 : 150),
        });
    }
}
