/*
 * The screen without a runner: made-up runs that move on by themselves, for looking at the design and working on it.
 * It takes the place of fetch and EventSource, so the screen itself does not know.
 */
{
    const MINUTE = 60_000;
    const started = Date.now() - 74_000;
    const step = (key, name, status = 'queued', conclusion = null, command = null) => ({
        key, name, status, conclusion, command, startedAt: null, completedAt: null, lines: 0,
    });
    const names = ['Set up job', 'Run actions/checkout@v7', 'Install packages', 'Run the checks', 'Complete job'];
    const job = (id, name, needs, more = {}) => ({
        id, jobId: id, name, needs, caller: null, services: [], held: null, peakMemory: null,
        status: 'queued', conclusion: null, startedAt: null, completedAt: null,
        steps: names.map((one, index) => step(String(index), one, 'queued', null, index === 2 ? 'npm ci' : index === 3 ? 'npm test -- --coverage' : null)),
        ...more,
    });
    /** The server works these out from the remote. Here they are made up with the rest. */
    const linked = (one) => ({
        ...one,
        commitUrl: `https://github.com/acme/bookings/commit/${one.headSha}`,
        ...(one.pull && { pullUrl: `https://github.com/acme/bookings/pull/${one.pull}` }),
    });
    const run = (number, title, more) => linked({
        number, title, workflow: 'CI', file: '.github/workflows/ci.yml', event: 'pull_request', base: 'main', pull: null,
        partial: false, attemptOf: null, headSha: (number * 7919 + 0xa1b2c3d).toString(16).padEnd(40, 'c4e8a1'), baseSha: '9'.repeat(40),
        status: 'completed', conclusion: 'success', annotations: [], artifacts: [], report: { state: 'sent' }, place: number,
        typical: { lint: 38_000, types: 52_000, 'test.1': 141_000, 'test.2': 148_000, browser: 212_000, build: 64_000 },
        ...more,
    });
    const plan = () => [
        job('lint', 'Code style', []),
        job('types', 'Types', []),
        job('test.1', 'Tests (node 22)', ['lint', 'types']),
        job('test.2', 'Tests (node 24)', ['lint', 'types']),
        job('browser', 'Browser tests', ['lint', 'types']),
        job('build', 'Build', ['test', 'browser']),
    ].map((one) => (one.id.startsWith('test.') ? { ...one, jobId: 'test' } : one));
    /** Where each step begins, as a part of its job. */
    const cuts = [0, 0.1, 0.16, 0.36, 0.95, 1];
    const end = (jobs, from, times) =>
        jobs.map((one) => {
            const [conclusion, begin, length, memory] = times[one.id];
            let at = from + begin * 1000;

            return {
                ...one, status: 'completed', conclusion, peakMemory: memory ? memory * 1024 ** 2 : null,
                startedAt: at, completedAt: at + length * 1000,
                steps: one.steps.map((s, index) => {
                    const result = conclusion === 'failure' ? (index < 3 ? 'success' : index === 3 ? 'failure' : 'skipped') : conclusion;
                    const each = length * 1000 * (cuts[index + 1] - cuts[index]);
                    const done = { ...s, lines: 9, status: 'completed', conclusion: result, startedAt: at, completedAt: at + each };
                    at += each;

                    return done;
                }),
            };
        });
    const good = { lint: ['success', 2, 36, 310], types: ['success', 3, 51, 890], 'test.1': ['success', 55, 139, 1240], 'test.2': ['success', 70, 150, 1310], browser: ['success', 196, 208, 1890], build: ['success', 405, 61, 960] };
    const bad = { ...good, 'test.2': ['failure', 70, 97, 1290], build: ['skipped', 405, 0, 0] };
    const past = (number, title, branch, minutes, times, more = {}) => {
        const createdAt = Date.now() - minutes * MINUTE;
        const jobs = end(plan(), createdAt, times);

        return run(number, title, { branch, createdAt, startedAt: createdAt, completedAt: Math.max(...jobs.map((j) => j.completedAt)), jobs, ...more });
    };
    const small = (id, name, conclusion, seconds) => (createdAt) => end([job(id, name, [])], createdAt, { [id]: [conclusion, 1, seconds, 420] });
    const other = (number, title, branch, minutes, workflow, jobs, more = {}) => {
        const createdAt = Date.now() - minutes * MINUTE;
        const made = jobs(createdAt);

        return run(number, title, { workflow, file: `.local-actions/workflows/${workflow.toLowerCase()}.yml`, branch, createdAt, startedAt: createdAt, completedAt: made[0].completedAt, jobs: made, typical: {}, ...more });
    };

    const now = run(48, 'Let customers change a booking from the confirmation page', {
        branch: 'feature/change-booking', pull: 212, status: 'in_progress', conclusion: null, createdAt: started, startedAt: started, completedAt: null, report: null, jobs: plan(),
    });
    /** A second run of the same workflow, on another branch, caught in the middle of its tests. It stays there. */
    const since = Date.now() - 130_000;
    const halfway = end(plan(), since, good).map((one) => {
        if (['lint', 'types'].includes(one.id)) {
            return one;
        }

        const isGoing = one.jobId === 'test';

        return {
            ...one, status: isGoing ? 'in_progress' : 'queued', conclusion: null, peakMemory: null, completedAt: null,
            startedAt: isGoing ? one.startedAt : null,
            steps: one.steps.map((s, index) => {
                const status = !isGoing || index > 3 ? 'queued' : index === 3 ? 'in_progress' : 'completed';

                return { ...s, status, conclusion: status === 'completed' ? 'success' : null, startedAt: status === 'queued' ? null : s.startedAt, completedAt: status === 'completed' ? s.completedAt : null };
            }),
        };
    });
    const all = [
        run(50, 'Update the date picker', { branch: 'chore/date-picker', event: 'push', status: 'queued', conclusion: null, createdAt: Date.now(), startedAt: null, completedAt: null, report: null, jobs: plan(), typical: {} }),
        run(49, 'Send a receipt after each booking', { branch: 'feature/receipts', pull: 213, status: 'in_progress', conclusion: null, createdAt: since, startedAt: since, completedAt: null, report: null, jobs: halfway }),
        now,
        past(47, 'Show prices in the visitor’s own currency', 'feature/currency', 38, bad, {
            conclusion: 'failure', pull: 209,
            annotations: [
                { level: 'error', message: 'expected "€12,50" to be "€12.50"', job: 'test.2' },
                { level: 'warning', message: 'The cache of packages was not found, so all were fetched again.', job: 'browser' },
            ],
            artifacts: ['1/coverage/coverage.zip', '1/screenshots/browser-screenshots.zip'],
        }),
        other(46, 'Show prices in the visitor’s own currency', 'feature/currency', 39, 'Dependencies', small('trivy', 'Trivy', 'success', 24), { pull: 209 }),
        past(45, 'Fix the time zone of reminder emails', 'fix/reminder-time', 96, good, { pull: 207 }),
        past(44, 'Merge pull request 206: faster search', 'main', 172, good, { event: 'push', base: null }),
        past(43, 'Search as you type', 'feature/faster-search', 240, { ...good, browser: ['cancelled', 196, 40, 900], build: ['skipped', 230, 0, 0] }, { conclusion: 'cancelled', report: null }),
        other(42, 'Search as you type', 'feature/faster-search', 241, 'Secrets', small('gitleaks', 'Gitleaks', 'success', 9), { report: { state: 'failed', message: 'This commit is not on GitHub yet. Push the branch, and it is reported.' } }),
    ];
    const machine = {
        version: '0.1.0', repo: 'bookings', act: '0.2.99', cpus: 12, processorsEach: 3.6, paused: false,
        docker: { memoryTotal: 8.3e9, memoryFree: 4.4e9, busy: 0.46 },
        host: { heat: 0, memoryFree: 0.42, pressure: 1, busy: 0.4, onBattery: false },
        budget: { jobs: 2, cpuShare: 0.6, memoryShare: 0.75 }, watch: 'all', github: { repository: 'acme/bookings', report: true },
    };
    const failing = [
        '\u001b[32m✓\u001b[39m src/basket.test.ts \u001b[2m(14 tests)\u001b[22m',
        '\u001b[32m✓\u001b[39m src/reminders.test.ts \u001b[2m(9 tests)\u001b[22m',
        '\u001b[31m❯\u001b[39m src/price.test.ts \u001b[2m(11 tests | \u001b[22m\u001b[31m1 failed\u001b[39m\u001b[2m)\u001b[22m',
        '',
        '\u001b[31;1mFAIL\u001b[0m  src/price.test.ts > shows the price in euros',
        '\u001b[31mAssertionError: expected "€12,50" to be "€12.50"\u001b[39m',
        '',
        '    \u001b[2m18|\u001b[22m   const text = showPrice(1250, "EUR");',
        '    \u001b[2m19|\u001b[22m   \u001b[31mexpect(text).toBe("€12.50");\u001b[39m',
        '      |                \u001b[31m^\u001b[39m',
        '',
        ' Test Files  \u001b[31m1 failed\u001b[39m | \u001b[32m41 passed\u001b[39m (42)',
        '      Tests  \u001b[31m1 failed\u001b[39m | \u001b[32m388 passed\u001b[39m (389)',
        '::error file=src/price.test.ts,line=19::expected "€12,50" to be "€12.50"',
    ];
    const settingUp = [
        '⭐ Run Set up job', '🚀  Start image=catthehacker/ubuntu:act-latest', '  🐳  docker pull image=catthehacker/ubuntu:act-latest platform= username= forcePull=false',
        '  🐳  docker create image=catthehacker/ubuntu:act-latest platform= network="host"', '  🐳  docker run image=catthehacker/ubuntu:act-latest platform= network="host"',
        "  ☁  git clone 'https://github.com/actions/checkout' # ref=v7", "  ☁  git clone 'https://github.com/actions/setup-node' # ref=v7",
    ];
    const gettingCode = ['::group::Getting Git ready', 'git version 2.51.0', 'Added the folder to safe.directory', '::endgroup::', '[command]/usr/bin/git log -1 --format=%H', '4744e36b9c1f0d2a7e85c3'];
    const installing = [
        '::group::Environment details', 'node: v24.24.0', 'npm: 11.21.3', '::endgroup::',
        'npm warn deprecated inflight@1.0.6: this module is not supported', 'added 412 packages, and audited 413 packages in 9s', '', '1 moderate severity vulnerability', '', 'To address all issues, run:', '  npm audit fix --force',
    ];
    const subjects = 'basket reminders account price search calendar rooms invoices'.split(' ');
    const deeds = ['opens', 'saves', 'shows the right total', 'keeps what was typed', 'refuses an empty name', 'works without a mouse', 'survives a reload', 'says what is wrong'];
    const passing = [
        'node: v24.24.0', 'npm: 11.21.3', '',
        ...subjects.flatMap((subject, index) => deeds.map((deed, at) => `\u001b[32m✓\u001b[39m ${subject} ${deed} \u001b[2m(${((index * 37 + at * 91) % 240) + 3}ms)\u001b[22m`)),
        '', ' Test Files  \u001b[32m8 passed\u001b[39m (8)', '      Tests  \u001b[32m64 passed\u001b[39m (64)', '   Duration  6.41s',
    ];
    const closing = ['Cleaning up container for job'];
    const writtenBy = [settingUp, gettingCode, installing, passing, closing];
    const stream = new EventTarget();
    const send = (name, data) => stream.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
    const lines = (texts) => texts.map((text) => ({ time: Date.now(), text }));
    const written = {};

    /** The run that goes on while you look: [job, start, length] in seconds. */
    const schedule = [['lint', 2, 36], ['types', 3, 49], ['test.1', 53, 70], ['test.2', 58, 64, 53], ['browser', 124, 60, 54], ['build', 186, 30]];

    function move() {
        const passed = ((Date.now() - started) / 1000) % 226;
        const from = Date.now() - passed * 1000;
        now.startedAt = from;
        const isOver = passed > 217;
        now.status = isOver ? 'completed' : 'in_progress';
        now.conclusion = isOver ? 'success' : null;
        now.completedAt = isOver ? from + 217_000 : null;
        now.report = isOver ? { state: 'sent' } : null;

        for (const [id, begin, length, heldFrom] of schedule) {
            const one = now.jobs.find((j) => j.id === id);
            const part = (passed - begin) / length;
            one.held = heldFrom && passed > heldFrom && part < 0 ? (id === 'browser' ? 'This job needs about 2.3 GB, and Docker has 2.6 GB free.' : 'Seeing what the last job takes first.') : null;
            one.status = part >= 1 ? 'completed' : part >= 0 ? 'in_progress' : 'queued';
            one.conclusion = part >= 1 ? 'success' : null;
            if (part < 0) {
                Object.keys(written).filter((key) => key.startsWith(`${id}/`)).forEach((key) => delete written[key]);
            }

            one.startedAt = part >= 0 ? from + begin * 1000 : null;
            one.completedAt = part >= 1 ? from + (begin + length) * 1000 : null;
            one.steps.forEach((s, index) => {
                const [a, b] = [cuts[index], cuts[index + 1]];
                s.status = part >= b ? 'completed' : part >= a ? 'in_progress' : 'queued';
                s.conclusion = part >= b ? 'success' : null;
                s.startedAt = part >= a ? from + (begin + a * length) * 1000 : null;
                s.completedAt = part >= b ? from + (begin + b * length) * 1000 : null;
            });
            const running = one.steps.find((s) => s.status === 'in_progress');

            if (running) {
                const key = `${id}/${running.key}`;
                const count = (written[key] ??= []).length;
                const text = writtenBy[Number(running.key)];
                // As many as the time that has passed asks for, so that a step is always written to its end.
                const part = (Date.now() - running.startedAt) / (length * (cuts[Number(running.key) + 1] - cuts[Number(running.key)]) * 900);
                const line = lines(text.slice(count, Math.ceil(part * text.length)));

                if (line.length) {
                    written[key].push(...line);
                    send('log', { run: 48, job: id, step: running.key, from: count, lines: line });
                }
            }
        }

        send('run', now);
        const busy = now.jobs.filter((j) => j.status === 'in_progress').length;
        machine.docker.busy = 0.08 + busy * 0.24 + Math.random() * 0.06;
        machine.docker.memoryFree = 6.1e9 - busy * 1.5e9 - Math.random() * 2e8;
        machine.host.memoryFree = 0.46 - busy * 0.06;
        send('machine', machine);
    }

    const answers = [
        [/^GET runs$/, () => all],
        [/^GET machine$/, () => machine],
        [/^GET runs\/(\d+)$/, (number) => all.find((one) => one.number === Number(number))],
        [/^GET runs\/(\d+)\/log/, (number, query) => {
            const key = `${query.get('job')}/${query.get('step')}`;
            const found = all.find((one) => one.number === Number(number));
            const s = found.jobs.find((j) => j.id === query.get('job')).steps.find((one) => one.key === query.get('step'));

            return { from: 0, lines: number === '48' ? (written[key] ??= []) : lines(s.conclusion === 'skipped' ? [] : s.conclusion === 'failure' ? failing : writtenBy[Number(s.key)]) };
        }],
        [/^GET choices/, () => ({
            branch: 'feature/change-booking', branches: ['feature/change-booking', 'feature/currency', 'fix/reminder-time', 'main'],
            pulls: [{ number: 212, title: 'Let customers change a booking', branch: 'feature/change-booking' }],
            workflows: [
                { file: '.github/workflows/ci.yml', name: 'CI', events: ['push', 'pull_request'], jobs: [{ id: 'lint', name: 'Code style' }, { id: 'types', name: 'Types' }, { id: 'test', name: 'Tests' }, { id: 'browser', name: 'Browser tests' }] },
                { file: '.local-actions/workflows/secrets.yml', name: 'Secrets', events: ['push', 'pull_request'], jobs: [{ id: 'gitleaks', name: 'Gitleaks' }] },
                { file: '.local-actions/workflows/dependencies.yml', name: 'Dependencies', events: ['push', 'pull_request'], jobs: [{ id: 'trivy', name: 'Trivy' }] },
            ],
        })],
        [/^POST settings$/, (_, __, body) => {
            const { jobs, cpuShare, memoryShare, report, ...rest } = body;
            Object.assign(machine, rest);
            Object.assign(machine.budget, JSON.parse(JSON.stringify({ jobs, cpuShare, memoryShare })));
            if (report !== undefined) machine.github.report = report;
            send('machine', machine);

            return machine;
        }],
        [/^POST runs\/(\d+)\/first$/, (number) => {
            const found = all.find((one) => one.number === Number(number));
            found.place = Math.min(...all.map(({ place }) => place)) - 1;
            send('run', found);

            return {};
        }],
        [/^POST runs\/(\d+)\/cancel$/, (number) => {
            const found = all.find((one) => one.number === Number(number));

            if (found.status === 'queued') {
                Object.assign(found, { status: 'completed', conclusion: 'cancelled', completedAt: Date.now() });
                found.jobs.forEach((one) => Object.assign(one, { status: 'completed', conclusion: 'cancelled' }));
                send('run', found);
            }

            return {};
        }],
    ];

    window.fetch = async (address, { method = 'GET', body } = {}) => {
        const { pathname, searchParams } = new URL(address, 'http://demo/');
        const path = pathname.replace(/^\/api\//, '');

        for (const [pattern, answer] of answers) {
            const found = pattern.exec(`${method} ${path}`);

            if (found) {
                const data = JSON.parse(JSON.stringify(answer(found[1], searchParams, body && JSON.parse(body))));

                return { ok: true, json: async () => data };
            }
        }

        return { ok: false, json: async () => ({ message: 'This is a design to look at. Nothing runs here.' }) };
    };
    window.EventSource = class {
        constructor() {
            setTimeout(() => this.onopen?.(), 0);
        }

        addEventListener(name, listener) {
            stream.addEventListener(name, listener);
        }
    };
    setInterval(move, 900);
    move();
}
