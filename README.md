# Local Actions

Your GitHub Actions workflows, on your own computer. Watch them live, and let the pull request know how they ended.

![A run that goes on: what is busy, what waits, and how long it still takes](docs/runs.png)

## Start

You need [Docker](https://docs.docker.com/get-docker/), running, and Node.js 22 or newer. In your repository:

```sh
npx --allow-git=root github:oilmonegov/local-actions
```

Open the address it gives you, and push a branch. That is all: there is nothing to configure, and nothing is added to your repository. The first start downloads about 1 GB.

To type less, install it once: `npm install --global --allow-git=root github:oilmonegov/local-actions`. The rest of this page says `local-actions`.

## Every day

You work as you always do. Each branch you push is checked, merged into the branch it goes to, as GitHub would do it.

| You want to                      | Do this                                            |
| -------------------------------- | -------------------------------------------------- |
| Check before you push            | `local-actions check`                              |
| Run one workflow, or one job     | `local-actions run --workflow ci --job tests`      |
| Check a pull request             | `local-actions run --pull 12` (after `up --github`) |
| See what went wrong              | Open the run. It says it in words, with the command to try |
| Ask somebody for help            | Press **Copy the problem**, and paste it           |
| Hold everything for a while      | `local-actions pause`, and `resume`                |
| Stop it                          | `local-actions down`                               |

![A run that failed: what went wrong, the command to try, and the end of the log](docs/failed.png)

Logs are drawn as what they are: tests as a wall you can take in at once, results as numbers, and “it should be” against “it was”. Press **As written** for the exact text, and **Find in this log** to search it.

Only commits are checked, never changes you have not committed. `check` says what is wrong, and ends with 0 only when all passed, so it fits in a git hook or a script.

## Work with AI agents

Claude, Codex, Gemini, Grok, Cursor or any other: an agent that can run a command can use it, with nothing to set up.

```sh
local-actions add agents    # a short note in AGENTS.md, so that every agent knows
```

`local-actions check` starts by itself, waits, and prints what broke, why, and the end of the log. Each ending has its own exit code, and `--json` gives the same as data. The [guide for agents](docs/agents.md) is also in the command: `local-actions guide`.

## Tell your team

```sh
local-actions up --report
```

Now every commit gets a tick or a cross, and the pull request gets one comment that says what passed and what failed. It uses your [`gh`](https://cli.github.com) login, and no GitHub minutes.

**To let it decide about merging**, add the status `local-actions` to _Require status checks to pass_ in your branch rules. It is green only when every workflow that the commit starts has passed.

> A report says what a teammate's computer found, and anybody who may write to the repository can set a status. That is fine in a team that trusts each other. For others, let GitHub run the checks. The end of a failed log is in the comment, for everybody who can read the repository.

## Stop paying for minutes

Move a workflow from `.github/workflows/` to `.local-actions/workflows/`. Then it runs here, and no longer on GitHub. Leave there what only GitHub should do, like deploying.

The same folder is the place for checks you never had. Any workflow works, and some are ready to copy:

```sh
local-actions add secrets           # keys and passwords in the code
local-actions add dependencies      # packages with known weaknesses
local-actions add static-analysis   # dangerous mistakes, in 30 languages
local-actions add infrastructure    # Dockerfiles, Terraform, Kubernetes
local-actions add workflows         # mistakes in the workflows themselves
```

## It is careful with your computer

Two jobs go at once, never more. Before each one starts, it looks at what is **free right now**: memory, processors and heat. A job that does not fit waits, and says why. When the computer gets hot, jobs slow down.

Is your computer strong? Press 3, 4 or Auto on the screen, or `local-actions up --jobs 4`.

## What it expects

Put things where it looks, and you need no settings:

| Where                                 | What                                                              |
| ------------------------------------- | ----------------------------------------------------------------- |
| `.github/workflows/`                  | Runs here and on GitHub                                           |
| `.local-actions/workflows/`           | Runs only here                                                    |
| `.local-actions/machine.Dockerfile`   | The machine for your jobs, when they need more than the usual one |
| `.local-actions/secrets.env`          | Secrets for your jobs, as `NAME=value`. Keep it out of git        |
| `.local-actions/config.json`          | Only if you want something else: see [the settings](docs/settings.md) |

## Good to know

- Only Linux jobs run. Those for macOS and Windows are left to GitHub.
- Jobs cannot use Docker themselves, and get no `GITHUB_TOKEN`.
- `git fetch` does not run the branches of others, and pull requests from forks never run.

More about [what differs from GitHub, and how it keeps you safe](docs/how-it-works.md).

## Work on it

```sh
npm ci && npm test    # needs no Docker
npm run demo          # the screen, with made-up runs
```

[MIT](LICENSE). It stands on [act](https://github.com/nektos/act), which runs the workflows: see the [notices](THIRD_PARTY_NOTICES.md). Not made or endorsed by GitHub.
