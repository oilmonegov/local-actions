/* Which workflows an event starts, by GitHub's rules for branches and paths, and what GitHub would hand to them. */

/** @returns {Map<string, string>} the commit of each branch as it was last pushed */
export function readPushed(output) {
    return new Map(
        output
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split(' '))
            .filter(([, ref]) => ref !== 'refs/remotes/origin/HEAD')
            .map(([sha, ref]) => [ref.replace('refs/remotes/origin/', ''), sha]),
    );
}

/** After "git push", git itself moves refs/remotes/origin/<branch>, so nothing has to be asked of GitHub. */
export function pushesBetween(before, now) {
    return [...now]
        .filter(([branch, sha]) => before.get(branch) !== sha)
        .map(([branch, sha]) => ({ branch, sha, before: before.get(branch) }));
}

/** GitHub's patterns: * stays in a folder, ** does not, ? and + repeat the character before them. */
export function matchesPattern(pattern, text) {
    const source = String(pattern).replace(
        /\*\*\/|\*\*|\*|[.\\^$|(){}]/g,
        (found) =>
            ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[found] ??
            `\\${found}`,
    );

    try {
        return new RegExp(`^${source}$`).test(text);
    } catch {
        return pattern === text;
    }
}

/** Patterns are read in order, and a later "!pattern" takes out what an earlier one let in. */
function isIn(patterns, text) {
    return [patterns]
        .flat()
        .map(String)
        .reduce(
            (is, pattern) =>
                pattern.startsWith('!')
                    ? is && !matchesPattern(pattern.slice(1), text)
                    : is || matchesPattern(pattern, text),
            false,
        );
}

function passes(filter, branch, files) {
    if (filter.branches && !isIn(filter.branches, branch)) {
        return false;
    }

    if (filter['branches-ignore'] && isIn(filter['branches-ignore'], branch)) {
        return false;
    }

    // Without the list of files (a branch we have not seen before), it is better to check than to miss.
    if (!files) {
        return true;
    }

    if (filter.paths && !files.some((file) => isIn(filter.paths, file))) {
        return false;
    }

    return !(
        filter['paths-ignore'] &&
        files.length > 0 &&
        files.every((file) => isIn(filter['paths-ignore'], file))
    );
}

const startsForPullRequest = (filter) =>
    !filter.types ||
    [filter.types].flat().some((type) => ['opened', 'synchronize'].includes(type));

/**
 * The event by which a push starts this workflow, or null. A branch other than the default is taken to have a pull
 * request, because we cannot know. It is then checked once, merged, and not a second time as a push.
 */
export function eventForPush({ on }, { branch, defaultBranch, files }) {
    if (
        branch !== defaultBranch &&
        on.pull_request &&
        startsForPullRequest(on.pull_request)
    ) {
        return passes(on.pull_request, defaultBranch, files)
            ? 'pull_request'
            : null;
    }

    if (!on.push) {
        return null;
    }

    const onlyTags =
        (on.push.tags || on.push['tags-ignore']) &&
        !on.push.branches &&
        !on.push['branches-ignore'];

    return !onlyTags && passes(on.push, branch, files) ? 'push' : null;
}

/** The event to use when somebody starts a workflow by hand. */
export function eventByHand({ on }, isDefaultBranch) {
    const wanted = isDefaultBranch
        ? ['push', 'workflow_dispatch', 'pull_request']
        : ['pull_request', 'push', 'workflow_dispatch'];

    return wanted.find((event) => on[event]) ?? Object.keys(on)[0] ?? 'push';
}

/** Whether the end of a run of another workflow starts this one. */
export const followsRun = ({ on }, { workflow, branch }) =>
    Boolean(on.workflow_run) &&
    [on.workflow_run.workflows ?? []].flat().includes(workflow) &&
    [on.workflow_run.types ?? ['completed']].flat().includes('completed') &&
    passes(on.workflow_run, branch, null);

/** The event file GitHub would hand to the workflow. */
export function eventFor(run, defaultBranch, fullName = null) {
    const [owner, name] = fullName?.split('/') ?? [];
    const repository = {
        default_branch: defaultBranch,
        ...(fullName ? { full_name: fullName, name, owner: { login: owner }, fork: false } : {}),
    };
    // Workflows ask whether a pull request comes from a fork. Those never run here.
    const repo = fullName ? { repo: { full_name: fullName, fork: false } } : {};
    const number = run.pull ?? run.number;

    if (run.event === 'pull_request') {
        return {
            action: 'synchronize',
            number,
            repository,
            pull_request: {
                number,
                title: run.title,
                draft: false,
                labels: [],
                base: { ref: run.base ?? defaultBranch, sha: run.baseSha, ...repo },
                head: { ref: run.branch, sha: run.headSha, ...repo },
            },
        };
    }

    if (run.event === 'workflow_run') {
        return {
            action: 'completed',
            repository,
            workflow_run: {
                name: run.after?.workflow,
                conclusion: run.after?.conclusion,
                event: run.after?.event,
                head_branch: run.branch,
                head_sha: run.headSha,
            },
        };
    }

    return {
        ref: `refs/heads/${run.branch}`,
        before: run.baseSha,
        after: run.headSha,
        repository,
        inputs: run.inputs ?? {},
        head_commit: { id: run.headSha, message: run.title },
    };
}
