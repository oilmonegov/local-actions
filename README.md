<h1 align="center">Local Actions</h1>

<p align="center">
    Your GitHub Actions workflows, on your own computer.<br>
    Watch them live, read what broke in plain words, and let the pull request know.
</p>

<p align="center">
    <a href="https://github.com/oilmonegov/local-actions/actions/workflows/ci.yml"><img alt="Tests" src="https://github.com/oilmonegov/local-actions/actions/workflows/ci.yml/badge.svg?branch=main"></a>
    <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-171717"></a>
</p>

<p align="center">
    <a href="#start">Start</a> ·
    <a href="#every-day">Every day</a> ·
    <a href="#work-with-ai-agents">AI agents</a> ·
    <a href="#tell-your-team">Tell your team</a> ·
    <a href="#documentation">Documentation</a>
</p>

<picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/runs-dark.png">
    <img alt="A run that goes on: a map of its jobs, what is busy, what waits, and how long it still takes" src="docs/runs.png">
</picture>

## Why

- **No minutes to pay for.** The workflows you already have run here, unchanged.
- **Know before you push.** One command checks your last commit and says what broke.
- **It still counts for merging.** Your pull request gets the result, without using GitHub's machines.
- **Your computer stays usable.** It looks at free memory, processors and heat before each job.

The workflows themselves are run by [act](https://github.com/nektos/act). Local Actions puts around it what a team needs every day: a queue, a live screen, a history, limits, and reports to GitHub.

## Start

You need:

- [Docker](https://docs.docker.com/get-docker/), running
- [Node.js](https://nodejs.org) 22 or newer
- macOS or Linux

In your repository:

```sh
npx --allow-git=root github:oilmonegov/local-actions
```

Open the address it gives you, and push a branch. That is all. There is nothing to configure, and nothing is added to your repository. The first start downloads about 1 GB.

**Install it once, to type less.** The rest of this page says `local-actions`.

```sh
npm install --global --allow-git=root github:oilmonegov/local-actions
```

To update, run the same line again, and then `local-actions up` in your repository.

## Every day

Work as you always do. Each branch you push is checked, merged into the branch it goes to, as GitHub would do it. To know it before you push:

```console
$ local-actions check
Run 12 (ci): http://localhost:4500/#/runs/12
  ● Tests
  ✓ Code style
  ✗ Tests
✗ Run 12, ci on feature/prices@3e98afb: failure

Tests: Run node --test
  “adds up” failed.
  It ran: node --test
  The end of its log:
    AssertionError [ERR_ASSERTION]: 2 == 3
    …
  All of it: local-actions log 12 --job tests --step 1
```

It checks your last commit, never changes that are not committed. It ends with 0 only when all passed, so it fits in a script or a git hook.

| You want to                       | Do this                                             |
| --------------------------------- | --------------------------------------------------- |
| Check this branch                 | `local-actions check`                               |
| Check one workflow, or one job    | `local-actions check --workflow ci --job tests`     |
| Check a pull request              | `local-actions check --pull 12` (after `up --github`) |
| Run again only what failed        | `local-actions rerun 12 --failed`                   |
| Search a log                      | `local-actions log 12 --find "TypeError"`           |
| Hold the queue, and let it go on  | `local-actions pause`, `local-actions resume`       |
| Stop it, and keep its runs        | `local-actions down`                                |

[All commands](docs/commands.md)

### When something breaks

The screen says it in words: which job, at which step, what the test wanted and what it got, and the command to try yourself. Tests are drawn as a wall you can take in at once. Press **As written** for the exact log, or **Copy the problem** to ask somebody for help.

<picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/failed-dark.png">
    <img alt="A run that failed: the map shows where, and below it stand what went wrong, the command to try, and the end of the log" src="docs/failed.png">
</picture>

## Work with AI agents

Claude, Codex, Gemini, Grok, Cursor or any other: an agent that can run a command can use it. There is nothing to set up. To tell every agent that works in your repository:

```sh
local-actions add agents    # a short note in AGENTS.md
```

An agent then runs `local-actions check`, reads what broke, repairs it and checks again. Each ending has [its own exit code](docs/agents.md#check-your-work), so "it failed" is never mistaken for "nothing was checked", and `--json` gives the same answer as data. The [guide for agents](docs/agents.md) is also in the command: `local-actions guide`.

## Tell your team

```sh
local-actions up --report
```

Now every commit gets a tick or a cross on GitHub, and the pull request gets one comment that says what passed and what failed. It uses your [`gh`](https://cli.github.com) login, and stays on until `up --no-report`.

**To let it decide about merging,** add the status `local-actions` to _Require status checks to pass_ in your branch rules. It is green only when every workflow that the commit starts has passed.

> [!IMPORTANT]
> A report says what a teammate's computer found, and anybody who may write to the repository can set a status. That is fine in a team that trusts each other. For others, let GitHub run the checks. The comment holds the end of a failed log, for everybody who can read the repository.

## Stop paying for minutes

Move a workflow from `.github/workflows/` to `.local-actions/workflows/`. Then it runs only here. Leave with GitHub what only GitHub should do, like deploying.

The same folder is the place for checks you never had. Some are ready to copy:

| Add it with                         | It finds                                |
| ----------------------------------- | --------------------------------------- |
| `local-actions add secrets`         | Keys and passwords in the code          |
| `local-actions add dependencies`    | Packages with known weaknesses          |
| `local-actions add static-analysis` | Dangerous mistakes, in 30 languages     |
| `local-actions add infrastructure`  | Mistakes in Dockerfiles, Terraform and Kubernetes |
| `local-actions add workflows`       | Mistakes in the workflows themselves    |

## It is careful with your computer

At most two jobs go at once. Before each one starts, it looks at what is **free right now**: memory, processors and heat. A job that does not fit waits, and says why. When the computer gets hot, jobs slow down.

Is your computer strong? Choose 3, 4 or Auto on the screen, or run `local-actions up --jobs 4`.

## Make it yours

Put things where it looks, and you need no settings:

| Where                               | What                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `.github/workflows/`                | Runs here and on GitHub                                           |
| `.local-actions/workflows/`         | Runs only here                                                    |
| `.local-actions/machine.Dockerfile` | The machine for your jobs, when they need more than the usual one |
| `.local-actions/secrets.env`        | Secrets for your jobs, as `NAME=value`. Keep it out of git        |
| `.local-actions/config.json`        | Only when you want something else: [the settings](docs/settings.md) |

## Is it for you?

It fits when your workflows run on Linux, and you trust the code that you check. Know this first:

- **Only Linux jobs run.** Those for macOS and Windows are left to GitHub.
- **Jobs cannot use Docker,** so `docker build` does not work in them. Services do.
- **Jobs get no `GITHUB_TOKEN`,** and no secrets but those you give.
- **Work of strangers does not run.** Pull requests from forks never do, and `git fetch` does not run the branches of others, unless you name them.
- **A container is not a wall.** A job uses your network. Run code that you trust.

[What differs from GitHub, and how it keeps you safe](docs/how-it-works.md)

## Documentation

| Page                                          | For                                              |
| --------------------------------------------- | ------------------------------------------------ |
| [Commands](docs/commands.md)                  | Every command and option                         |
| [Settings](docs/settings.md)                  | What you can change, and the defaults            |
| [When it does not work](docs/troubleshooting.md) | Common problems, and what to do               |
| [How it works](docs/how-it-works.md)          | What differs from GitHub, and safety             |
| [For AI agents](docs/agents.md)               | How an agent checks its work                     |
| [Contributing](CONTRIBUTING.md)               | Changing Local Actions itself                    |

## Remove it

```sh
local-actions remove                    # in each repository: its container, runs and downloads
npm uninstall --global local-actions
```

The images that it shares between repositories stay in Docker. `docker image ls` shows them, as `local-actions` and `catthehacker/ubuntu`.

## Licence

[MIT](LICENSE). It stands on [act](https://github.com/nektos/act) and others: see the [notices](THIRD_PARTY_NOTICES.md). Not made or endorsed by GitHub.
