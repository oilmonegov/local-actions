# Local Actions

Run your repository's GitHub Actions workflows on your own computer, watch them live in the browser, and tell the pull request how they ended. It saves the GitHub minutes, and keeps the check.

![A run that goes on now, with the queue and how the computer is doing](docs/runs.png)

It reads the same `.github/workflows` files, and runs them in Docker with the open source runner [act](https://github.com/nektos/act).

## Start

You need [Docker](https://docs.docker.com/get-docker/), running, Node.js 22 or newer, and about 4 GB of disk. In a git repository:

```sh
npx github:oilmonegov/local-actions
```

It asks what should start checks by itself, and says where the screen is, usually http://localhost:4500. Nothing is added to your repository. The first start downloads the machine image, which takes a few minutes.

To have it as a command: `npm install --global github:oilmonegov/local-actions`, and then `local-actions`.

## What starts a run

| You choose                     | What is checked                                                                |
| ------------------------------ | ------------------------------------------------------------------------------ |
| The whole repository           | Every branch you push, and the default branch when it moves (`git pull` too)   |
| Open pull requests             | Each new commit on one, merged into the branch it goes to                      |
| Some branches                  | Only those                                                                     |
| Nothing                        | What you start yourself                                                        |

Change it any time under Settings, or with `local-actions up --watch all|pulls|none|main,develop`.

To start one yourself, press **New run**, or:

```sh
local-actions run                         # this branch, as last committed
local-actions run --pull 12               # a pull request (needs "up --github")
local-actions run --workflow ci --job tests
local-actions check                       # the same as run, and wait: the exit code is the result
```

A run starts from a fresh clone of the commit. Changes that you have not committed are never part of it. A newer commit on the same branch cancels the run of the one before.

If you check a commit before you push it, and its base has not moved, it is not checked again after the push.

## More checks, that never cost GitHub minutes

Workflows in `.local-actions/workflows/` run here and never on GitHub. They are ordinary workflow files, so any tool, any language and any image will do. Some are ready to copy:

```sh
local-actions add                    # which there are
local-actions add secrets            # Gitleaks
local-actions add static-analysis    # Semgrep
local-actions add dependencies       # Trivy
```

**To stop paying for a workflow on GitHub**, move its file from `.github/workflows/` to `.local-actions/workflows/`. As long as a file is in both worlds, it runs in both.

## Tell GitHub

```sh
local-actions up --report
```

Then every run is told to GitHub under your name, with the login of [`gh`](https://cli.github.com) or `GH_TOKEN`:

- **A status for each workflow**, like `local-actions/ci`.
- **One status for all of them, `local-actions`.** It is green only when the newest run of every workflow that this commit starts has passed. Choose it under _Require status checks to pass_ in your branch rules, and nothing merges without it.
- **The report**: each job, its time, and the last lines of what failed. There are two ways, which you set as `report` in the configuration:
    - `"comment"` (the default) writes one comment on the pull request, and keeps changing that one. It uses no GitHub minutes at all.
    - `"check"` shows the report as a check on the commit. Run `local-actions add github-report` first, and merge the small workflow it adds. It runs for a few seconds for each report, which counts as minutes in a private repository.

A run of jobs that you chose by hand is never reported, because it does not speak for the whole workflow.

> **Know what you trust.** A report says what a teammate's computer found. GitHub did not see it happen, and anybody who may write to the repository can set a status. For people you do not trust, let GitHub run the checks. The end of a failed log is in the report too, so in a public repository everybody can read it.

## The budget

By default two jobs go at once, with at most 60% of Docker's processors and 75% of its memory. Set your own, from 1 to as many as you like, or `auto`, on the screen, in the configuration, or with `up --jobs 4`.

The budget is the most, not a promise. Before each job starts, Local Actions looks at what is **free at that moment**: Docker's memory and processors, and the memory pressure, heat and battery of the computer itself. A job that does not fit is held back, and says why. It learns how much memory each of your jobs takes. When the computer gets hot, the jobs that run are slowed down, and no new one starts until it has cooled.

Runs wait in a queue that survives a restart. You can put one first, take one out, or hold the queue (`local-actions pause`).

## Configuration

All of it is optional, in `.local-actions/config.json`:

| Setting         | Default                          | What it is                                                                  |
| --------------- | -------------------------------- | --------------------------------------------------------------------------- |
| `watch`         | `"all"`                          | `"all"`, `"pulls"`, a list of branches, or `false`                          |
| `jobs`          | `2`                              | The most jobs at once, or `"auto"`                                          |
| `cpuShare`      | `0.6`                            | The part of Docker's processors for all jobs                                |
| `memoryShare`   | `0.75`                           | The part of Docker's memory for all jobs                                    |
| `image`         | `"catthehacker/ubuntu:act-latest"` | The image that stands in for `ubuntu-latest`                              |
| `machine`       | none                             | Build that image instead: `"php"`, or the path of your own Dockerfile       |
| `machineArgs`   | `{}`                             | Its build arguments, like `{ "PHP_VERSION": "8.4" }`                        |
| `platforms`     | `{}`                             | Images for other `runs-on` labels                                           |
| `caches`        | `{}`                             | Folders that jobs keep between runs, like `{ "npm": "/root/.npm" }`         |
| `report`        | `"comment"`                      | `"comment"` or `"check"`                                                    |
| `defaultBranch` | found                            | The branch pull requests go to                                              |
| `repository`    | found                            | `owner/name` on GitHub                                                      |
| `keep`          | `200`                            | How many runs to keep                                                       |
| `port`          | `4500`                           | The first port to try                                                       |

What somebody chooses on the screen goes before the file, and only counts on their computer.

**PHP projects** can set `"machine": "php"`: the machine then has PHP, Composer and what a browser needs, so that no job has to fetch them.

**Secrets**: put them in `.local-actions/secrets.env` as `NAME=value`, and that file in `.gitignore`. Without it, jobs get no secrets at all. Think before you give a deploy key: a workflow that deploys would then really deploy.

## Where it differs from GitHub

- **Linux only.** Jobs for macOS and Windows are skipped, with a warning on the run and in the report.
- **The processor.** On an Apple computer the jobs run on ARM. GitHub's usually run on Intel.
- **The machine image** is smaller than GitHub's. A tool that GitHub has preinstalled can be missing: use a `machine` of your own.
- **A branch counts as a pull request** when a workflow has both `push` and `pull_request`, so it is checked once, merged.
- **`GITHUB_TOKEN` is empty**, so actions that talk to GitHub's API fail or skip.
- Schedules and tags start nothing here. `docker build` and other uses of Docker inside a job do not work, on purpose.
- The variable `GITHUB_WORKFLOW` has a prefix. `${{ github.workflow }}` is right.
- Two repositories each have their own container, queue and budget, and do not count each other's jobs. They do both see how much is free.

## Safety

- The screen answers only on this computer (`127.0.0.1`), and refuses requests from other websites by their `Host` and by a header they cannot send.
- The runner uses Docker's socket, so it can do whatever you can do with Docker. **The jobs never get it.** Everything act asks of Docker goes through a gate, which refuses containers that want a folder of this computer, its devices, or full rights.
- Your repository is mounted read-only.
- It writes down what it makes, and can remove only that. Other containers, volumes and networks are out of its reach.
- Your GitHub login is only handed over with `--github` or `--report`. It stays in the runner, is not given to act or the jobs, and can be read by whoever can use Docker on this computer.
- Jobs use the network of Docker's machine, as act does by default. A job can reach the screen there and pretend to be you, for example to start another run. So run code you trust: pull requests from forks are never started.

## How it works

One container for each repository, `local-actions-<name>-<mark>`, holds the runner, the screen and act. Its database is SQLite, in a volume. `lib/run.mjs` holds the states, `lib/runner.mjs` the queue and the runs, `lib/governor.mjs` decides who may start, `lib/gate.mjs` stands between act and Docker, and `public/` is the screen: plain JavaScript without a build step.

```sh
npm ci && npm test    # needs no Docker
npm run demo          # the screen with made-up runs, on http://localhost:4599
```

`local-actions down` stops it, and `local-actions remove` also removes its runs and downloads.

## Licence

[MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for act (MIT) and the Geist fonts (OFL 1.1). Not made or endorsed by GitHub.
