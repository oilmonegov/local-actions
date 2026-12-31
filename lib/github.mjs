/* The few things we ask GitHub. Only used when somebody turned it on, and only for this repository. */

/** @returns {{api: string, web: string, repository: string} | null} from the address of the "origin" remote */
export function parseRemote(address, override = null) {
    const [, host, path] =
        /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|(?:[^@/]+@))([^/:]+)(?::\d+(?=\/))?[/:](.+?)(?:\.git)?\/?$/.exec(
            address ?? '',
        ) ?? [];
    const repository = override ?? path;

    if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
        return null;
    }

    // An alias in ~/.ssh/config has no dot in it, or is like "github.com-work". It stands for github.com.
    const isAlias = !host?.includes('.') || /^github\.com-/.test(host) || host === 'ssh.github.com';
    const isElsewhere = /(^|\.)(gitlab\.com|bitbucket\.org|codeberg\.org|dev\.azure\.com)$/.test(host ?? '');

    // The code is somewhere else. Only a repository that the configuration names is on GitHub.
    if (isElsewhere && !override) {
        return null;
    }

    const site = isAlias || isElsewhere ? 'github.com' : host;

    return {
        host: site,
        api: site === 'github.com' ? 'https://api.github.com' : site.endsWith('.ghe.com') ? `https://api.${site}` : `https://${site}/api/v3`,
        web: `https://${site}/${repository}`,
        repository,
    };
}

export class GitHub {
    constructor({ api, web, repository, token, fetch: send = fetch }) {
        Object.assign(this, { api, web, repository, token, send });
    }

    async ask(method, path, body) {
        const response = await this.send(`${this.api}/repos/${this.repository}${path}`, {
            method,
            headers: {
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'local-actions',
                ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(20_000),
        });
        const text = await response.text();
        const data = text ? JSON.parse(text) : null;

        if (!response.ok) {
            throw Object.assign(new Error(explain(response.status, data?.message)), {
                status: response.status,
            });
        }

        return data;
    }

    /** The tick, cross or dot beside a commit. A branch rule can ask for it by its context. */
    setStatus(sha, { state, context, description, url }) {
        return this.ask('POST', `/statuses/${sha}`, {
            state,
            context,
            description: description.slice(0, 140),
            ...(url ? { target_url: url } : {}),
        });
    }

    async openPulls() {
        const pulls = await this.ask('GET', '/pulls?state=open&per_page=100');

        return pulls.map(readPull);
    }

    async pull(number) {
        return readPull(await this.ask('GET', `/pulls/${Number(number)}`));
    }

    async pullsOf(sha) {
        const pulls = await this.ask('GET', `/commits/${sha}/pulls`);

        return pulls.filter(({ state }) => state === 'open').map(readPull);
    }

    /** One comment for each workflow, changed in place, so that a pull request does not fill up with them. */
    async writeComment(pull, mark, body) {
        const text = `${mark}\n${body}`;

        for (let page = 1; page <= 10; page++) {
            const comments = await this.ask(
                'GET',
                `/issues/${pull}/comments?per_page=100&page=${page}`,
            );
            const ours = comments.find((comment) => comment.body?.startsWith(mark));

            if (ours) {
                try {
                    return await this.ask('PATCH', `/issues/comments/${ours.id}`, { body: text });
                } catch (error) {
                    // Somebody else on the team wrote that one.
                    if (![403, 404].includes(error.status)) {
                        throw error;
                    }
                }
            }

            if (comments.length < 100) {
                break;
            }
        }

        return this.ask('POST', `/issues/${pull}/comments`, { body: text });
    }

    /** Starts the small workflow that shows the report as a check. */
    dispatch(payload) {
        return this.ask('POST', '/dispatches', {
            event_type: 'local-actions',
            client_payload: payload,
        });
    }
}

const readPull = ({ number, title, draft, head, base, updated_at }) => ({
    number,
    title,
    draft: Boolean(draft),
    branch: head.ref,
    sha: head.sha,
    base: base.ref,
    isFork: head.repo?.full_name !== base.repo?.full_name,
    updated_at,
});

function explain(status, message = '') {
    if (status === 401) {
        return 'GitHub does not accept this login. Run "gh auth login", then start again.';
    }

    if (status === 422 && /no commit found/i.test(message)) {
        return 'This commit is not on GitHub yet. Push the branch, and it is reported.';
    }

    if (status === 403 || status === 404) {
        return `GitHub refused (${status}): this login may not write to the repository. ${message}`.trim();
    }

    return `GitHub answered ${status}. ${message}`.trim();
}
