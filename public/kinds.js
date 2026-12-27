/* What a job does, guessed from its name, and a small picture of it. A wrong guess does no harm: the name stands below. */

const pictures = {
    pull: 'M6 8.5v7M6 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M6 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M18 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M18 15.5V9a3 3 0 0 0-3-3h-3.5M14 3.5 11.5 6 14 8.5',
    push: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M3 12h5.5M15.5 12H21',
    security: 'm12 3 7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6zM9 12l2.2 2.2 4-4.2',
    browser: 'M5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4M3 9.2h18M6.6 6.6h.01M9.6 6.6h.01',
    deploy: 'M12 20v-9M8.5 14 12 10.5l3.5 3.5M7 17.5A4.3 4.3 0 0 1 6.3 9 6 6 0 0 1 17.7 8.2 4.7 4.7 0 0 1 17.5 17.5',
    data: 'M12 3.5c4.1 0 7.5 1.3 7.5 3s-3.4 3-7.5 3-7.5-1.3-7.5-3 3.4-3 7.5-3M4.5 6.5v11c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-11M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3',
    types: 'M5 7.5V5h14v2.5M12 5v14M9.5 19h5',
    style: 'M8.5 4C6.5 4 5.5 5 5.5 7v2c0 1.7-.8 3-2.5 3 1.7 0 2.5 1.3 2.5 3v2c0 2 1 3 3 3M15.5 4c2 0 3 1 3 3v2c0 1.7.8 3 2.5 3-1.7 0-2.5 1.3-2.5 3v2c0 2-1 3-3 3',
    tests: 'M9 3h6M10.3 3v6.2L5 18.3A1.8 1.8 0 0 0 6.6 21h10.8a1.8 1.8 0 0 0 1.6-2.7L13.7 9.2V3M7.6 14.8h8.8',
    docs: 'M6 3h8l4.5 4.5V21H6zM14 3v4.5h4.5M9 12.5h6M9 16.5h6',
    install: 'M12 4v11.5M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
    build: 'm12 3 8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    other: 'M5.5 4.5h13A1.5 1.5 0 0 1 20 6v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5M7.5 9l3 3-3 3M13 15h3.5',
};

/** The first that fits counts, so what says more stands first: "Browser tests" is about a browser. */
const words = [
    ['security', /secret|secur|scan|audit|codeql|semgrep|trivy|gitleaks|vulnerab/],
    ['browser', /browser|e2e|end.to.end|playwright|cypress|dusk|visual|screenshot/],
    ['deploy', /deploy|release|publish|ship/],
    ['data', /database|migrat|schema|\bsql\b|\bdb\b/],
    ['types', /types?\b|typecheck|phpstan|larastan|static|analy[sz]|mypy|\btsc\b/],
    ['style', /lint|style|format|pint|prettier|eslint|rubocop/],
    ['tests', /test|spec|pest|jest|unit|coverage|mutation/],
    ['docs', /\bdocs?\b|documentation|changelog/],
    ['install', /install|depend|set.?up|prepare/],
    ['build', /build|compile|bundle|package|image|docker|assets/],
];

export const kindOf = (job) => words.find(([, pattern]) => pattern.test(`${job.name} ${job.jobId ?? ''}`.toLowerCase()))?.[0] ?? 'other';

export const pictureOf = (kind) => pictures[kind] ?? pictures.other;
