# Working on Local Actions

To *use* Local Actions in a repository, read [docs/agents.md](docs/agents.md). This page is for changing the package itself.

## Commands

```sh
npm ci && npm test                          # all tests, without Docker
node --test tests/say.test.mjs              # one file
npm run demo                                # the screen with made-up runs, on http://localhost:4599
npm run ui                                  # only after changing public/ui/entry.js
```

## Where things are

More in [CONTRIBUTING.md](CONTRIBUTING.md).

| Path | What |
| --- | --- |
| `bin/local-actions.mjs` | The commands |
| `lib/launch.mjs`, `lib/checks.mjs`, `lib/answer.mjs` | What runs on the computer itself: start and stop, ready-made checks, answers in the terminal |
| `lib/app.mjs`, `lib/runner.mjs`, `lib/governor.mjs` | What runs in the container: the server, the queue, and what may start |
| `public/` | The screen. Plain modules, no build step. `say.js` holds the words, `blocks.js` reads logs |
| `checks/`, `templates/` | Checks, and the report workflow, that `add` copies |
| `tests/` | One file per part, with Node's own test runner |

## Rules

- Safety comes first, and is described in [docs/how-it-works.md](docs/how-it-works.md): this computer only, Host and header checks, no Docker socket for jobs, the repository read-only, and only our own containers are ever removed.
- One dependency (`yaml`). Do not add another without asking.
- Convention before configuration: a new setting needs a default that is right for most people.
- Plain words, for people whose first language may not be English. Colour only says a state.
- A skipped or unchecked job is never called passed.
- Change the behaviour, then its test, `--help`, `README.md` and `docs/`. All tests pass before a pull request; `main` changes only through one.
