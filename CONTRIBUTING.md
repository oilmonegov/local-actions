# Contributing

Thank you for helping. For a larger change, [open an issue](https://github.com/oilmonegov/local-actions/issues) first, so that we agree before you spend time on it.

## Try it

You need Node.js 22 or newer. Only a real run needs Docker.

```sh
npm ci
npm test              # all tests, without Docker
npm run demo          # the screen with made-up runs, on http://localhost:4599
```

To try your version for real, call it by its path inside another repository:

```sh
node ../local-actions/bin/local-actions.mjs check
```

Or put your checkout on PATH, so that `local-actions` is your version everywhere. Run this in the checkout:

```sh
npm link
```

To undo it, run `npm uninstall --global local-actions`. If you had it installed from GitHub before, [install it again](README.md#4-install-it-if-you-want-to-keep-it). A runner that is on already keeps its old code until `local-actions up`.

## What a change needs

- A branch and a pull request. `main` changes no other way.
- A test for what it does.
- The words in `--help`, the README and `docs/`, when it changes what people see.
- A default that is right for most people, before a setting.
- No new dependency without agreeing first. There is one: `yaml`.

[The safety rules](docs/how-it-works.md#what-keeps-you-safe) always hold: this computer only, no Docker for jobs, the repository read-only, and only what it made itself is ever removed.

## Where things are

| File                | What it does                                      |
| ------------------- | ------------------------------------------------- |
| `lib/runner.mjs`    | Sees pushes, keeps the queue, carries out runs    |
| `lib/run.mjs`       | The states of runs, jobs and steps                |
| `lib/governor.mjs`  | Decides who may start, and how fast               |
| `lib/gate.mjs`      | Stands between act and Docker                     |
| `lib/artifacts.mjs` | Stands between the jobs and act's place for artifacts |
| `lib/report.mjs`    | What GitHub is told                               |
| `lib/launch.mjs`    | Starts and stops the container                    |
| `lib/answer.mjs`    | What the commands answer                          |
| `public/say.js`     | The words on the screen                           |
| `public/blocks.js`  | Reads a log into parts: tests, results, traces    |
| `public/parts.js`   | Draws those parts                                 |
| `public/dialogs.js`, `public/fields.js` | The settings, a new run, and the fields in them |
| `public/`           | The screen: plain JavaScript, without a build step |
| `checks/`           | The ready-made checks that `add` copies           |
| `machines/`         | The ready-made machine for PHP                    |
| `demo/`             | The screen with made-up runs                      |

## Colour

The screen is black on white, or white on black. Colour is only for the state of something: green passed, red failed, amber is held back. What goes on now has the ink of the page. The names are at the top of `public/style.css`.

## The map and the timeline

`public/graph.js` draws the jobs as a route map: every job is a stop, and a line runs to each job that waits for it. Jobs that wait for the same several jobs share one junction. While a job runs, a train moves along its line, as far as the job probably is. `routesOf` counts where everything goes, and its tests keep lines away from stops they do not belong to. `public/kinds.js` guesses from a job's name which picture its stop gets. Before the first run, the first page plays an example on the same map. `public/tracks.js` draws when each job ran, and when the rest will probably run. `public/computer.js` is the panel at the side: how this computer does, and how much of it the jobs may use. What you change there is saved at once. The bar at the top shrinks with the scrolling: `app.js` sets how far, as `--fold`, and the style sheet draws every step from it.

## UI SDK

The controls, the timeline and the messages are web components of [UI SDK](https://ui-sdk.dev). They are in `public/ui/`, so nothing is fetched while you use the screen and nobody has to build anything. To add a part or take a new version, change `public/ui/entry.js` or `package.json`, then run `npm install` and `npm run ui`.
