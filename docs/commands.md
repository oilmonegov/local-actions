# Commands

Run them inside a git repository. Each repository has its own runner, queue and history.

From anywhere else, add `--repo <path>`. It works with every command that works on a repository, and also wins when you are inside another one. The path is a folder on this computer: the repository, a folder in it, or a worktree of it, absolute or from where you are. Without a branch, it is the one checked out there. The commands that the output suggests, such as `wait` and `log`, need the same `--repo` when you run them from elsewhere.

## Check your work

| Command                         | What it does                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `local-actions check [branch]`  | Runs what a push would start, waits, and says what broke. It starts Local Actions if it is not on |
| `local-actions run [branch]`    | The same without waiting                                                      |
| `local-actions wait [run]`      | Goes on waiting for a run                                                     |
| `local-actions rerun <run>`     | Runs it again. With `--failed`, only what failed                              |
| `local-actions cancel <run>`    | Stops a run                                                                   |

Without a branch, it is the one you are on. For `check` and `run`:

| Option              | What it does                                                           |
| ------------------- | ---------------------------------------------------------------------- |
| `--workflow <file>` | Only one workflow, by its file or its name: `ci.yml`, `ci`             |
| `--job <name>`      | Only this job, with what it needs. Can be given more than once         |
| `--pull <number>`   | A pull request instead of a branch. Needs `up --github` or `up --report` |
| `--timeout <seconds>` | Waits at most this long. The run itself goes on                      |
| `--if-missing`      | For `run` only: queues only the workflows with no run yet at this commit |

When you ask again for a commit that is still being checked, you get the run that goes on, not a second one.

The workflow file comes from the branch or pull request that is checked, not from the folder or branch you are on. When that branch does not have the workflow of `--workflow` but its base does (the base of the pull request, otherwise the default branch), nothing is queued and the answer says so: `"feature/x" has no .local-actions/workflows/local-claude-review.yml. Merge "main" into it.` Merge the base into the branch, commit and check again. For a pull request, push too, then run `git fetch` where the runner looks.

### Run only what is missing

`local-actions run --pull 12 --if-missing` queues only the workflows that have no run yet at the newest commit of the pull request. A schedule can call it as often as it likes, also while the watcher is on.

- A workflow has a run when one at this commit is waiting, running or done. **A failed run counts as done**, so it is not run again. It does not matter who started it.
- A cancelled run does not count, and neither does one of single jobs (`--job`).
- When nothing is missing, it prints `already queued, running or done for <commit>`. With `--json`, the runs it found are listed with `"already": true`.
- **Exit code 0 does not mean that the checks passed.** It means that the command did what you asked. To know how the checks went, use `local-actions show <run>`.
- The history keeps about the last 200 runs. A commit whose run is gone from it counts as missing.

It does not go with `--job` or `--wait`.

## See what happened

| Command                     | What it does                                                         |
| --------------------------- | -------------------------------------------------------------------- |
| `local-actions status`      | The last 15 runs. A queued one ends with its place, like `(2nd)`     |
| `local-actions show [run]`  | How a run stands, and what is wrong with it                          |
| `local-actions log [run]`   | The log of what failed, or of what runs now                          |
| `local-actions logs`        | What the runner itself says                                          |

Without a number, it is the last run of the branch you are on. For `log`:

| Option          | What it does                                       |
| --------------- | -------------------------------------------------- |
| `--job <id>`    | The steps of one job                               |
| `--step <key>`  | One step, by its number or its name                |
| `--lines <n>`   | How many lines of each step, from the end (200)    |
| `--find <text>` | Only the lines with this text, in all steps        |

## Start, stop and change

| Command                        | What it does                                                       |
| ------------------------------ | ------------------------------------------------------------------ |
| `local-actions up`             | Starts it, and shows where the screen is. No command at all does the same |
| `local-actions pause`          | Holds the queue. What runs goes on to its end                      |
| `local-actions resume`         | Lets the queue go on                                               |
| `local-actions report <run>`   | Tells GitHub about one run. With `--print`, it only shows the text |
| `local-actions add [check]`    | Copies a ready-made check into your repository, or lists them      |
| `local-actions add agents`     | Writes a note for AI agents in `AGENTS.md`                         |
| `local-actions guide`          | Prints the [guide for AI agents](agents.md)                        |
| `local-actions down`           | Stops it. Runs and downloads are kept                              |
| `local-actions remove`         | Stops it, and removes its runs and downloads. Asks first, unless you add `--yes` |

For `up`:

| Option                  | What it does                                                                     |
| ----------------------- | -------------------------------------------------------------------------------- |
| `--jobs <number>`       | How many jobs at once, or `auto` for what fits. Also limits how many runs go together |
| `--watch <what>`        | What starts by itself: `all`, `pulls`, `none`, or branches like `main,develop`. Put `pulls` in the list for both: `pulls,main` |
| `--github`              | Uses your `gh` login to find pull requests. `--no-github` turns it off           |
| `--report`              | The same, and tells GitHub how each run ends. `--no-report` turns it off         |
| `--port <number>`       | Uses this port                                                                   |
| `--open`                | Opens the screen                                                                 |
| `--force`               | Starts again even when a run is going, which stops that run                      |

What you choose here is remembered for this repository, on this computer.

## Which version

`local-actions --version` (or `-v`) prints the version of the command on the first line. When Local Actions is on for this repository, a second line says which version runs there. It warns on standard error, and still exits with 0, when the two are not the same code. `local-actions up` then starts the runner from the install of the command. `--repo <path>` asks about another repository.

## In scripts

Each ending has its own exit code:

| Code | It means                                                  |
| ---- | --------------------------------------------------------- |
| 0    | All passed, or the command did what you asked             |
| 1    | A check failed, or was cancelled                          |
| 2    | The command was not written properly                      |
| 3    | Still running when the time was up                        |
| 4    | It could not be done, or nothing was checked. It says why |

Add `--json` to `check`, `run`, `wait`, `show`, `log`, `status`, `rerun` or `cancel` for one JSON object on standard output. Everything else goes to standard error.

Where runs are in the answer, each has `pullUrl` and `commitUrl`, its addresses on GitHub. `pullUrl` is missing without a pull request, and both are missing when the remote `origin` is not on GitHub. `log` and `cancel` answer without them. `show` without `--json` prints them too.

A cancelled run also has `reason`: `superseded by run N`, `cancelled by user` or `stopped by a restart of Local Actions`. It is missing for other runs, and for runs cancelled before reasons were saved. `show` without `--json` puts it after the state, in its first line.

To check before each push, put this in `.git/hooks/pre-push`, and make it executable:

```sh
#!/bin/sh
local-actions check
```
