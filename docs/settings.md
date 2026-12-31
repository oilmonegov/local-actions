# Settings

You need none of these. Each has a default that suits most repositories.

Put what your whole team should share in `.local-actions/config.json`. What you choose on the screen, or with `up`, counts only on your computer, and goes first.

```json
{
    "watch": "pulls",
    "jobs": 3
}
```

## What starts by itself

| Setting         | Default | Choose                                                                                     |
| --------------- | ------- | ------------------------------------------------------------------------------------------ |
| `watch`         | `"all"` | `"all"`: every branch you push. `"pulls"`: open pull requests. `["main"]`: only these. `["pulls", "main"]`: open pull requests and pushes to `main`. `false`: nothing |
| `defaultBranch` | found   | The branch that yours go to                                                                |

With `"all"`, a branch counts when you push it from this computer. The default branch, and branches you name, count when `git pull` or `git fetch` brings them too.

With your GitHub login (`up --github`, `up --report` or `"pulls"`), it also catches up on open pull requests, soon after it starts and every 5 minutes. With `"pulls"` it takes all of them, with a list of names those of the named branches, and with `"all"` those whose branch you pushed from this computer. With `false` it takes none. The commit has to be in this repository (`git fetch`). [What it skips](how-it-works.md#pushes-it-did-not-see).

## How much of the computer

| Setting       | Default | Choose                                                  |
| ------------- | ------- | ------------------------------------------------------- |
| `jobs`        | `2`     | The most jobs at once, or `"auto"` for what fits        |
| `cpuShare`    | `0.6`   | The part of Docker's processors for all jobs, 0.1 to 1  |
| `memoryShare` | `0.75`  | The part of Docker's memory for all jobs, 0.1 to 1      |

`jobs` also limits how many runs go together, so that reviews of different pull requests do not wait for each other. With `2`, at most two runs go at once. With `"auto"`, at most 4. Two runs of the same workflow on the same branch still go one after the other. So do all runs of one workflow when the repository has a Docker action of its own, because they would share its image.

Jobs that call a model use its rate limit and budget faster when they go together. Choose `1` to make them go one by one.

These are the most, not a promise. Fewer jobs go when the computer is hot, short of memory or busy, and the screen says which. macOS warns of little memory early, so its mild warning counts only when less than a quarter is free.

## The machine for your jobs

A tool is missing? GitHub's machine has more ready than ours. Either install it in a step, or make a `.local-actions/machine.Dockerfile`:

```dockerfile
FROM catthehacker/ubuntu:act-latest
RUN apt-get update && apt-get install --yes shellcheck
```

It is found by itself, and built at the next `local-actions up`.

| Setting       | Default                              | Choose                                                                |
| ------------- | ------------------------------------ | --------------------------------------------------------------------- |
| `machine`     | `.local-actions/machine.Dockerfile`, if it is there | `"php"` for a ready one with PHP, Composer and browser libraries, or the path of a Dockerfile |
| `machineArgs` | `{}`                                 | Its build arguments: `{ "PHP_VERSION": "8.4" }`                       |
| `image`       | `"catthehacker/ubuntu:act-latest"`   | An image to use as it is                                              |
| `platforms`   | `{}`                                 | Images for other `runs-on` labels: `{ "big-machine": "ubuntu:24.04" }` |
| `caches`      | `{}`                                 | Folders to keep between runs: `{ "npm": "/root/.npm" }`               |

## GitHub

| Setting      | Default     | Choose                                                                           |
| ------------ | ----------- | -------------------------------------------------------------------------------- |
| `report`     | `"comment"` | `"comment"`: one comment on the pull request. `"check"`: a check on the commit   |
| `repository` | found       | `"owner/name"`                                                                   |

This only says _how_ to report. `local-actions up --report` turns it on, for you, and it stays on until `up --no-report`.

For `"check"`, first run `local-actions add github-report` and merge the small workflow it adds. It runs for some seconds with each report, which counts as minutes in a private repository.

## The rest

| Setting | Default | Choose                                  |
| ------- | ------- | --------------------------------------- |
| `port`  | `4500`  | The first port to try                   |
| `keep`  | `200`   | How many runs to keep                   |

See also [every command and option](commands.md).
