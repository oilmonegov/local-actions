# How it works

One container for each repository holds the runner, the screen and [act](https://github.com/nektos/act). It sees your commits, puts runs in a queue, and gives each a fresh clone of its commit. Everything it knows is in a small SQLite database, in a Docker volume.

## What differs from GitHub

- **Linux only.** A workflow of which no job can run here is left to GitHub, and does not hold up the `local-actions` status. If it is only in `.local-actions/workflows/`, it counts as not passed, because nobody looked.
- **Your processor.** On an Apple computer, jobs run on ARM. GitHub's usually run on Intel.
- **Fewer tools are ready.** See [the machine for your jobs](settings.md#the-machine-for-your-jobs).
- **A branch counts as a pull request** when a workflow has both `push` and `pull_request`. It is checked once, merged. With `--github` or `--report` it knows where the pull request goes. Otherwise it takes the default branch.
- **No `GITHUB_TOKEN`.** Actions that talk to GitHub fail or skip.
- **No Docker inside jobs,** so `docker build` does not work. Services and container actions do.
- **Schedules and tags** start nothing.
- **A workflow that follows another** (`workflow_run`) runs after it. If that one deploys, it does so only if you gave it the secrets.
- The variable `GITHUB_WORKFLOW` has a prefix. `${{ github.workflow }}` is right.

## What keeps you safe

- **Only this computer** reaches the screen. Other websites are refused.
- **Jobs never get Docker.** All that act asks of Docker passes a gate. It refuses folders and devices of your computer, full rights, and the volumes and networks of others. A volume that a workflow names is a new one, made for that run.
- **Your repository cannot be changed.** It is mounted read-only.
- **It removes only what it made,** which it writes down.
- **Files in the repository cannot change how it is checked.** act's own settings files (`.actrc`, `.env`, `.secrets`) are not read.
- **Your login** is used only with `--github`, `--report` or `watch: "pulls"`, only for the GitHub it belongs to, and never handed to a job. Whoever can use Docker on this computer can read it.

What it cannot promise: a job uses your network, and can reach the screen and pretend to be you. A job is a container, not a wall. So run code that you trust.

## Several repositories

Each has its own container, queue and budget. They do not count each other's jobs, but they all look at what is free.

## Where things are in the code

| File                | What it does                                      |
| ------------------- | ------------------------------------------------- |
| `lib/runner.mjs`    | Sees pushes, keeps the queue, carries out runs    |
| `lib/run.mjs`       | The states of runs, jobs and steps                |
| `lib/governor.mjs`  | Decides who may start, and how fast               |
| `lib/gate.mjs`      | Stands between act and Docker                     |
| `lib/report.mjs`    | What GitHub is told                               |
| `public/say.js`     | The words on the screen                           |
| `public/blocks.js`  | Reads a log into parts: tests, results, traces    |
| `public/parts.js`   | Draws those parts                                 |
| `public/`           | The screen: plain JavaScript, without a build step |

## Colour

The screen is black on white, or white on black. Colour is only for the state of something: green passed, red failed, amber is held back. What goes on now has the ink of the page. The names are at the top of `public/style.css`.

## The map and the timeline

`public/graph.js` draws the jobs as a route map: every job is a stop, and a line runs to each job that waits for it. Jobs that wait for the same several jobs share one junction. While a job runs, a train moves along its line, as far as the job probably is. `routesOf` counts where everything goes, and its tests keep lines away from stops they do not belong to. `public/kinds.js` guesses from a job's name which picture its stop gets. Before the first run, the first page plays an example on the same map. `public/tracks.js` draws when each job ran, and when the rest will probably run. `public/computer.js` is the panel at the side: how this computer does, and how much of it the jobs may use. What you change there is saved at once. The bar at the top shrinks with the scrolling: `app.js` sets how far, as `--fold`, and the style sheet draws every step from it.

## UI SDK

The controls, the timeline and the messages are web components of [UI SDK](https://ui-sdk.dev). They are in `public/ui/`, so nothing is fetched while you use the screen and nobody has to build anything. To add a part or take a new version, change `public/ui/entry.js` or `package.json`, then run `npm install` and `npm run ui`.
