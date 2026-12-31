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
    <a href="#what-it-is">What it is</a> ·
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

## What it is

When you push to GitHub, GitHub Actions runs your tests and checks on its own machines. That works well, but you wait for it, in a private repository you pay for the minutes, and you only find out what is wrong after you have pushed.

Local Actions runs those same checks on your own computer. It reads the workflow files that you already have in `.github/workflows/`, runs them in Docker, and shows you what happens on a page in your browser. You do not have to change those files or learn a new way to write them.

This is what it gives you:

- **You know it before you push.** One command checks your last commit and tells you what broke.
- **You use no GitHub minutes** for what runs here.
- **Your pull request still gets its result.** If you want, Local Actions tells GitHub how each run ended, so that your team sees it and it can decide about merging.
- **Your AI agent can check its own work,** instead of telling you that it is probably fine.
- **Your computer stays usable.** Before each job it looks at how much memory and processor is free, and how hot the computer is. If there is no room, the job waits.

The workflows themselves are run by [act](https://github.com/nektos/act), a well-known tool for exactly that. On its own, act runs a workflow once and prints the log in your terminal. Local Actions adds what you need to use it every day: it notices your pushes, keeps a queue and a history, draws every run, explains failures, guards your computer, and reports to GitHub.

## Start

### What you need

- [Docker](https://docs.docker.com/get-docker/), running. Every job runs in a container, so that it cannot change your own files.
- [Node.js](https://nodejs.org) 22 or newer
- macOS or Linux
- A git repository with at least one workflow in `.github/workflows/`

### 1. Start it

Open a terminal in your repository, and run:

```sh
npx --allow-git=root github:oilmonegov/local-actions
```

The first time, it asks what should start checks by itself. Press Enter for the usual answer, which is every branch that you push. You can change it later under **Settings**.

Then it gets everything ready. The first start downloads about 1 GB, mostly the machine that your jobs run in, so give it some minutes. After that it starts in seconds. When it is ready, it prints an address:

```console
Local Actions is on http://localhost:4500
```

### 2. Open that address in your browser

It is a page on your own computer. Nobody else can reach it, and there is no account to make. If another program uses 4500 already, you get another number, so go by what it printed.

As long as nothing has run, the page shows an example, so that you see what to expect:

![The first page: "Push a branch, and it is checked here", with an example of a run drawn as a map](docs/first-screen.png)

Your terminal is free again. Local Actions goes on in the background, and you can close the page without stopping anything.

### 3. Run your first check

There are two ways. Take the one that suits you:

- **Push a branch,** as you always do. The page notices it, and the run begins.
- **Press New run** on the page, choose a branch, and press **Add to the queue**. Nothing has to be pushed for that.

You then see your jobs as a map. Each stop is a job, and a line leads to the jobs that wait for it. A small train moves along while a job runs. Green has passed, red has failed, and amber waits for room on your computer. Click on a job to read its log while it is being written.

### 4. Install it, if you want to keep it

The long command is fine to try it once. To type only `local-actions` from now on, install it. The rest of this page expects that you did.

```sh
npm install --global --allow-git=root github:oilmonegov/local-actions
```

To update it later, run the same line again, and then `local-actions up` in your repository.

To check that the command is on your PATH, and which install answers:

```sh
command -v local-actions
local-actions --version
```

The first line says where the command is. The second says its version and, in a repository where Local Actions is on, the version that runs there. A runner that you started earlier with `npx` stays on that old copy until you run `local-actions up`.

Local Actions adds nothing to your repository by itself. What it knows is kept in Docker.

## Every day

Most of the time you do nothing special. You push a branch, and Local Actions checks it in the background. With your GitHub login (`up --github` or `up --report`), it also [catches up](docs/how-it-works.md#pushes-it-did-not-see) on open pull requests that got a push while it was off. Workflows for pull requests check your branch **merged into the branch it goes to**, as they do on GitHub, so you also find out when your work and that of somebody else do not fit together.

### Check before you push

If you would rather know it first, commit your work and run this:

```sh
local-actions check
```

It checks your last commit, waits until it is done, and tells you in the terminal how it went. When something broke, you do not have to search the log:

```console
Run 12 (ci): http://localhost:4500/#/runs/12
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

Repair it, commit, and run `local-actions check` again. Changes that you have not committed are not checked. It warns you when there are any.

If it passed and you push it afterwards, that commit is not checked a second time, unless the branch it goes to has changed in the meantime.

### What you will use most

| You want to                       | Do this                                             |
| --------------------------------- | --------------------------------------------------- |
| Check this branch                 | `local-actions check`                               |
| Check one workflow, or one job    | `local-actions check --workflow ci --job tests`     |
| Check a repository from elsewhere | `local-actions check --repo ../bookings`           |
| Check a pull request              | `local-actions check --pull 12` (after `up --github`) |
| Queue only what has no run yet    | `local-actions run --pull 12 --if-missing`          |
| Run again only what failed        | `local-actions rerun 12 --failed`                   |
| Search a log                      | `local-actions log 12 --find "TypeError"`           |
| Hold the queue, and let it go on  | `local-actions pause`, `local-actions resume`       |
| Stop it, and keep its runs        | `local-actions down`                                |

[All commands](docs/commands.md)

With `--if-missing`, a run that failed counts as done and a cancelled one does not. Exit code 0 then does not mean the checks passed.

Every run on the screen links to its commit on GitHub, and to its pull request when it has one.

### When something breaks

Open the run on the page. At the top it says in one sentence what happened, and the map shows where. Below that you find:

- **What went wrong,** in plain words. When a test failed, that is what it expected and what it got.
- **The command to try yourself,** so that you can repeat it in your own terminal.
- **The end of the log,** with tests, results and errors drawn so that you can take them in at once. Press **As written** if you want the exact text.
- **Copy the problem,** which puts all of this on your clipboard, to send to a colleague or paste into an AI chat.

When you have repaired it, or when it was only a bad connection, press **Run again** or **Only what failed**.

<picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/failed-dark.png">
    <img alt="A run that failed: the map shows where, and below it stand what went wrong, the command to try, and the end of the log" src="docs/failed.png">
</picture>

## Work with AI agents

An AI agent writes code quickly, and then tells you that it works. With Local Actions it can find out whether that is true. It runs the same checks that GitHub would run, reads what broke, repairs it, and checks again, before you ever look at it.

It works with any agent that can run a command: Claude Code, Codex, Gemini CLI, Cursor, Copilot and others. The model behind it makes no difference. There is no plugin and no key, because the agent uses the same command as you.

**Set it up once.** Install Local Actions as [described above](#4-install-it-if-you-want-to-keep-it), and then run this in your repository:

```sh
local-actions add agents
git add AGENTS.md
git commit -m "Tell AI agents how to run the checks"
```

This adds a short note to `AGENTS.md`, a file that most agents read by themselves when they start. It tells them which command to run, what the answers mean, and that they may not say "the checks pass" without having seen it.

**Then ask for work as you always do:**

> Add a discount code to the checkout. When you are done, run the checks and repair what breaks.

This is what the agent does with that:

1. It writes the code, and commits it.
2. It runs `local-actions check`, which starts Local Actions if it was off, and waits. You can watch the same run in your browser.
3. If something breaks, it gets a short answer: the step, the command, the likely cause and the end of the log. It repairs the mistake, commits, and checks again.
4. When all has passed, it tells you. The run is on the page, with the commit it was for, so you do not have to take its word for it.

The answer also makes clear whether your code is wrong or something else is, such as Docker being off. So the agent does not start to change code that was fine.

[Working with an AI agent](docs/working-with-agents.md) shows this step by step, with several agents at once, and what to do when it does not go well. The agent has [a guide of its own](docs/agents.md), which it can read with `local-actions guide`.

## Tell your team

At first, only you see the results. If you work with others, Local Actions can tell GitHub how each run ended, so that everybody sees it where they review your work. You need GitHub's own command, [`gh`](https://cli.github.com), and have to be logged in with it (`gh auth login`). Then run this once in your repository:

```sh
local-actions up --report
```

From now on, each commit that is checked gets a tick or a cross on GitHub. The pull request gets one comment that says what passed and what failed, and that comment is updated with every run, so it does not fill up the conversation. It is written under your name. To stop it, run `local-actions up --no-report`.

**To let it decide about merging,** add the status `local-actions` to _Require status checks to pass_ in your branch rules. It is green only when every workflow that the commit starts has passed.

> [!IMPORTANT]
> A report says what a teammate's computer found, and anybody who may write to the repository can set a status. That is fine in a team that trusts each other. For others, let GitHub run the checks. The comment holds the end of a failed log, for everybody who can read the repository.

## Stop paying for minutes

As long as a workflow is in `.github/workflows/`, GitHub runs it too. When you trust the results you get here, move it to `.local-actions/workflows/`. It then runs only on your computer, and GitHub no longer charges you for it. Turn on [the reports](#tell-your-team) first, so that your pull requests still show a result.

Leave with GitHub what only GitHub should do, like deploying.

The same folder is a good place for checks that you never had, because more of them cost you nothing. Some are ready to copy into your repository:

| Add it with                         | It finds                                |
| ----------------------------------- | --------------------------------------- |
| `local-actions add secrets`         | Keys and passwords in the code          |
| `local-actions add dependencies`    | Packages with known weaknesses          |
| `local-actions add static-analysis` | Dangerous mistakes, in 30 languages     |
| `local-actions add infrastructure`  | Mistakes in Dockerfiles, Terraform and Kubernetes |
| `local-actions add workflows`       | Mistakes in the workflows themselves    |

## It is careful with your computer

Tests can ask a lot of a computer, and you want to go on working while they run. So at most two jobs go at once. Before each one starts, Local Actions looks at what is **free right now**: memory, processors and heat. If a job does not fit, it waits, and the page tells you why. When the computer gets hot, the jobs slow down until it has cooled.

If your computer is strong, choose 3, 4 or Auto under **Jobs at once** on the page, or run `local-actions up --jobs 4`. Auto starts as many as fit.

## Make it yours

You do not have to configure anything. When you do need something else, there is a fixed place for it, and Local Actions finds it by itself:

| Where                               | What                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `.github/workflows/`                | Runs here and on GitHub                                           |
| `.local-actions/workflows/`         | Runs only here                                                    |
| `.local-actions/machine.Dockerfile` | The machine for your jobs, when they need more than the usual one |
| `.local-actions/secrets.env`        | Secrets for your jobs, as `NAME=value`. Keep it out of git        |
| `.local-actions/config.json`        | Only when you want something else: [the settings](docs/settings.md) |

## Is it for you?

It suits you when your workflows run on Linux, as most do, and when you trust the code that you check, such as your own and that of your team. It is not the same as GitHub in everything, so know this before you rely on it:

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
| [Working with an AI agent](docs/working-with-agents.md) | How you and your agent use it together |
| [For AI agents](docs/agents.md)               | The guide that the agent itself reads            |
| [Contributing](CONTRIBUTING.md)               | Changing Local Actions itself                    |

## Remove it

```sh
# In each repository: its container, runs and downloads
local-actions remove

npm uninstall --global local-actions
```

The images that it shares between repositories stay in Docker. `docker image ls` shows them, as `local-actions` and `catthehacker/ubuntu`.

## Licence

[MIT](LICENSE). It stands on [act](https://github.com/nektos/act) and others: see the [notices](THIRD_PARTY_NOTICES.md). Not made or endorsed by GitHub.
