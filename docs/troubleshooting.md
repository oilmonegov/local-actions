# When it does not work

`local-actions show` says what is wrong with the last run of your branch. `local-actions logs` shows what the runner itself says.

## It does not start

| It says                              | Do this                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| Docker is not running                | Start Docker, wait until it is ready, and try again                            |
| A run is going, and starting again would cancel it | Wait for the run. Or `local-actions up --force`, which stops it  |
| `secrets.env` is in git              | `git rm --cached .local-actions/secrets.env`, and add it to `.gitignore`. Change those secrets, because they stay in the history |
| This needs your login                | `gh auth login`                                                                |

## "command not found" for local-actions

The command is not installed, or the folder where npm puts commands is not on your PATH. Install it as the [README](../README.md#4-install-it-if-you-want-to-keep-it) says. `npx` alone does not put it on PATH. If it is still not found, `npm prefix --global` names a folder, and its `bin` folder has to be on your PATH.

## `--version` warns about the runner

`local-actions --version` compares itself with what runs for this repository. It warns when the version numbers differ, when the number is the same and the code is not, or when an older install started the runner. Run `local-actions up` to start the runner from the install that answers your command. While a run is going, wait for it first.

If it says that the running version could not be read, look at `local-actions logs`.

## Nothing happens after a push

- **Is it on?** `local-actions status` says so.
- **Is the queue held?** `local-actions resume`.
- **Does it watch this branch?** See **Starts by itself** on the screen.
- **Does a workflow start for this?** One with only a schedule or a tag starts nothing. Choose it by name: `local-actions run --workflow nightly`.
- **Is it in the default branch already?** Then there is nothing left to check.
- **Was it off when you pushed?** It catches up soon after it starts, and every 5 minutes, but only on open pull requests. It needs `up --github`, `up --report` or `"pulls"`, and the commit has to be in this repository (`git fetch`). Drafts, forks, and pull requests that changed in the last 5 minutes are skipped. A run that you cancelled is not queued again.

## A job waits

The job says why. It may need more memory than is free, the computer may be hot, or two jobs go already. It starts by itself when there is room. To allow more, raise **Jobs at once**, or give Docker more memory in its own settings.

## It passes on GitHub, and fails here

| The log says                               | Why, and what to do                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `command not found`                        | GitHub's machine has more tools ready. Install it in a step, or in [your own machine](settings.md#the-machine-for-your-jobs) |
| exit code 137, or out of memory            | Raise **Memory** under Settings, or run fewer jobs at once                      |
| `port is already allocated`                | A program on your computer uses it. Write `6379` in place of `6379:6379`, and the service chooses a free one |
| `exec format error`, `no matching manifest` | The image is made for Intel, and your computer has an ARM processor. Use an image made for both |
| `Cannot connect to the Docker daemon`      | Jobs get no Docker here. Leave this job to GitHub                               |
| `Bad credentials`, or a missing token      | Put what the job needs in `.local-actions/secrets.env`                          |
| Timeouts, `Could not resolve host`         | The internet was away. Run it again                                             |
| `no space left on device`                  | Docker's disk is full. Look with `docker system df` at what takes the room      |

**Tests that fail only sometimes** often wait too short a time for a busy computer. Run fewer jobs at once, or give those tests more time.

**"This branch cannot be merged"** means that it conflicts with the branch it goes to. Merge that branch into yours, solve the conflicts, and push.

## GitHub does not show the result

- Reports are off until `local-actions up --report`.
- The commit has to be on GitHub. A check before your push is told after it.
- To see what would be told: `local-actions report <run> --print`.

## Still stuck?

[Open an issue](https://github.com/oilmonegov/local-actions/issues) with what `local-actions --version` and `local-actions logs` say. Read the logs first, and take out what is private.
