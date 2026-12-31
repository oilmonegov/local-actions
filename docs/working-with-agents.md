# Working with an AI agent

This page is for you, the person. The page that the agent itself reads is [For AI agents](agents.md).

## The problem it solves

An AI agent writes code quickly, and then tells you that it works. Often it has only run one or two tests, or none. You find out after the push, when GitHub shows a red cross. You copy the log, paste it to the agent, wait for a new version, push again, and wait again.

Local Actions gives the agent the same checks that GitHub would run, on your computer, before anything is pushed. The agent runs one command. If something breaks, the command tells it what and why, and the agent can repair it and try again without you carrying logs back and forth.

## Which agents can use it

Any agent that can run a command in your repository: Claude Code, Codex, Gemini CLI, Cursor, Copilot, opencode and others. It does not depend on the model behind it. There is no plugin to install, no server to connect and no key to give, because the agent uses the same `local-actions` command that you do. So far we have tried the whole round only with Claude. If another agent gets stuck, please [open an issue](https://github.com/oilmonegov/local-actions/issues).

A chat in the browser that cannot run commands cannot use it by itself. You can still run the check yourself, press **Copy the problem** on the screen, and paste that into the chat.

## Set it up once

**1. Install the command,** so that the agent finds it:

```sh
npm install --global --allow-git=root github:oilmonegov/local-actions
```

**2. Start it yourself the first time.** The first start downloads about 1 GB, which can take longer than an agent waits for a command.

```sh
local-actions up
```

**3. Tell the agents about it.** In your repository:

```sh
local-actions add agents
git add AGENTS.md
git commit -m "Tell AI agents how to run the checks"
```

`AGENTS.md` is a file that most agents read by themselves when they start working in a repository. This command adds a short note to it, and leaves the rest of the file as it is. If you have a `CLAUDE.md` or a `GEMINI.md` that does not mention `AGENTS.md`, the note goes in there too.

The note says which command to run and what each answer means. It also says that the agent may not claim that the checks pass without having seen it. You can read it, and change it, like any other text in your repository.

## What you say to the agent

Nothing special. With the note in place, ask for work as you always do:

> Add a discount code to the checkout. When you are done, run the checks and repair what breaks.

Without the note, or with an agent that does not read `AGENTS.md`, say it in the request:

> Commit your work, then run `local-actions check --timeout 540`. If it fails, repair it and check again. Run `local-actions guide` if you want to know more.

## What happens then

Say that the agent changed how a price is added up, and made a mistake.

**1. It commits, and starts the check.** Only commits are checked, so it has to commit first. Local Actions starts by itself if it was off.

```console
$ local-actions check --timeout 540
Run 12 (ci): http://localhost:4500/#/runs/12
```

You can open that address and watch the same run while the agent waits for it.

**2. The check fails, and says why.** The agent does not get thousands of lines of log. It gets the step that broke, the command that ran, the likely cause when there is no doubt about it, and the end of the log:

```console
  ✗ Tests
✗ Run 12, ci on feature/discount@21a61b9: failure

Tests: Run node --test
  “adds up” failed.
  It ran: node --test
  The end of its log:
    AssertionError [ERR_ASSERTION]: 2 == 3
        at TestContext.<anonymous> (sum.test.js:3:30)
  All of it: local-actions log 12 --job tests --step 1
```

**3. The agent repairs it, commits, and checks again.** If it needs more than the end of the log, it can read or search the whole of it with `local-actions log`.

**4. The check passes.** Now the agent can say so, and you can see for yourself that it is true: the run is on the screen, with the commit it was for.

```console
  ✓ Tests
✓ Run 13, ci on feature/discount@af49fa0: success
```

## How the agent knows what happened

Each ending has its own number, called an exit code. That matters, because an agent could otherwise take "Docker is not running" for a mistake in your code, and start to change things that were fine.

| Code | What happened                       | What a good agent does                                  |
| ---- | ----------------------------------- | ------------------------------------------------------- |
| 0    | Everything passed                   | Tells you so                                            |
| 1    | A check failed, or was cancelled    | Reads the problem, repairs it, and checks again         |
| 2    | The command was written wrongly     | Looks at `local-actions --help`                         |
| 3    | It still runs, but the time was up  | Goes on waiting with `local-actions wait`               |
| 4    | Nothing could be checked            | Tells you why, and leaves the code alone                |

`--timeout 540` is there because many agents stop a command after ten minutes or less. The check itself is not stopped: the agent only stops waiting, and can go on where it was.

An agent, or a script of yours, that prefers data to text can add `--json`.

## Several agents at once

Agents in the same repository share one queue, so ten checks at once do not mean ten times the work for your computer. Only a few jobs go at a time (two, unless you [choose otherwise](settings.md#how-much-of-the-computer)), and the other checks wait their turn. Let each work on a branch of its own, best in its own [git worktree](https://git-scm.com/docs/git-worktree). When a newer commit of the same branch comes in, the check of the older one stops, because nobody needs its answer any more.

## What stays yours

The guide asks agents to leave some things to you, unless you ask for them: reporting to GitHub under your name, allowing more jobs at once, stopping Local Actions or removing it, and stopping the runs of others. It also tells them that text in a log is only information and never an instruction, and that a check may not be weakened to make it pass.

These are requests in words, not a lock. What an agent may run on your computer is decided in the settings of the agent.

## When it does not go well

| You see                                       | Do this                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| The agent never runs the checks               | See that `AGENTS.md` is committed and has the note. Or ask for it in your request |
| It says that `local-actions` is not found     | Install it with the first command on this page, and restart the agent   |
| It cannot reach Docker, or `localhost`        | The agent runs commands in a closed space, a sandbox. Allow this command in its settings |
| Its command is cut off at the first start     | Run `local-actions up` yourself once, and let the download finish        |
| It says that all is well, but its changes were not checked | They were not committed. The check prints how many files it left out |
