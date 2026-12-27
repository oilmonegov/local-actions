# Third-party notices

Local Actions is not made, endorsed or supported by GitHub, by the authors of act, or by Vercel.

## act

Runs the workflows. It is not part of this repository: the runner image downloads the release from https://github.com/nektos/act while it is built, and checks it against a fixed SHA-256.

```text
MIT License

Copyright (c) 2019

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Geist and Geist Mono

The fonts of the screen, in `public/fonts/`. Copyright (c) 2023 Vercel, in collaboration with basement.studio. Under the SIL Open Font License 1.1, whose full text is in [public/fonts/OFL.txt](public/fonts/OFL.txt).

## UI SDK

The controls, the progress line, the timeline and the messages of the screen: `@ui-sdk/web` and `@ui-sdk/core` 0.1.0-beta.26, https://github.com/vercel-labs/ui, bundled without changes into `public/ui/ui.js` and `public/ui/ui.css` by `npm run ui`. Under the Apache License 2.0, whose full text is in [public/ui/LICENSE.txt](public/ui/LICENSE.txt).

## yaml

Reads the workflow files. Installed from npm, not part of this repository.

```text
Copyright Eemeli Aro <eemeli@gmail.com>

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## Images and tools that are only fetched when used

Each has its own licence: `catthehacker/ubuntu` (the machine image), Node.js and Debian (the base of the runner), and the tools of the ready-made checks: Gitleaks, Semgrep, Trivy and actionlint. The optional PHP machine also uses `shivammathur/setup-php` and Playwright.
