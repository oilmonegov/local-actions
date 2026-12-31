# How it works

You push a commit. Then:

1. **It sees the push** in your repository on this computer, and finds the workflows that GitHub would start for it.
2. **It puts a run in the queue.** A newer commit of the same branch takes the place of an older one.
3. **It makes a fresh clone** of the commit, merged into the branch it goes to.
4. **A job starts when there is room.** Until then it waits, and says why.
5. **[act](https://github.com/nektos/act) runs the job** in a container of its own, and the screen shows it live.
6. **It tells GitHub,** if you want that.

## Pushes it did not see

Half a minute after Local Actions starts, and every 5 minutes after that, it compares the open pull requests with its runs and queues what is missing. So a push made while it was off still gets its run.

- **It needs your GitHub login,** from `up --github`, `up --report`, or `"pulls"` in [what starts by itself](settings.md#what-starts-by-itself).
- **The commit has to be in this repository.** Local Actions never fetches. After `git fetch`, a later round finds it.
- **It skips drafts, forks, and pull requests that changed in the last 5 minutes** on GitHub. They are looked at again each round.
- **A run that you cancelled stays cancelled.** One that a restart stopped is queued again.
- **It sees only open pull requests,** at most 100. A push to a branch without one is not caught up.

One container for each repository holds the runner, the screen and act. Everything it knows is in a small SQLite database, in a Docker volume on this computer.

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
- **Your login** is used only with `--github`, `--report` or `watch` with `"pulls"` in it, only for the GitHub it belongs to, and never handed to a job. Whoever can use Docker on this computer can read it.

What it cannot promise: a job uses your network, and can reach the screen and pretend to be you. A job is a container, not a wall. So run code that you trust.

## Several repositories

Each has its own container, queue and budget. They do not count each other's jobs, but they all look at what is free.

The code itself is described under [contributing](../CONTRIBUTING.md).
