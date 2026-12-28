# Contributing

Thank you for helping. For anything larger than a small fix, please open an issue first, so that we can agree on what it should do before you write it.

Only send code, texts and data that you may publish under the [MIT license](./LICENSE). Do not copy from projects with other terms, such as the GPL or AGPL.

## Set up

You need Node.js 22.22.2+, 24.15+ or 26+, and pnpm 12 or later.

| Command | What it does |
| --- | --- |
| `pnpm install` | Install the dependencies |
| `pnpm dev` | Start a browser with the extension and reload it on changes |
| `pnpm build` | Build the extension into `apps/extension/.output/chrome-mv3` |
| `pnpm check` | Types, ESLint, script tests, test timing, unit tests and module boundaries |
| `pnpm check:bundle` | Check the last build: sizes, forbidden modules, licenses |
| `pnpm verify` | `check`, `build` and `check:bundle`, as on GitHub |
| `pnpm test:e2e` | Build the test version and run it in Chromium; run `pnpm exec playwright install chromium` once before |

While you work, run what your change affects, for example `pnpm exec vitest run <files>`. GitHub runs everything on each pull request.

## How the code is organized

| Folder | Content | May depend on |
| --- | --- | --- |
| `packages/contracts` | Messages, stored formats and their schemas | nothing else here |
| `packages/core` | Prompts and rules that need no browser | `contracts` |
| `packages/model-capabilities` | What each model accepts, and the packaged model catalog | `contracts` |
| `packages/provider-clients` | One client per API protocol | `contracts`, `core`, `model-capabilities` |
| `apps/extension/entrypoints` | The service worker, content scripts and pages | everything |
| `apps/extension/src/background` | What the service worker does | all packages; no React, no DOM |
| `apps/extension/src/features` | The interface, by feature | all packages, `platform`, `ui` |
| `apps/extension/src/platform` | Browser APIs behind small interfaces | all packages |
| `apps/extension/src/ui` | Shared controls and design tokens | – |

ESLint and `pnpm check:boundaries` check these directions.

## Rules

- **The service worker is the only one that writes data and contacts providers.** Pages ask it through messages. A script in a web page receives only what its current task needs, never keys or the full settings.
- **Privacy.** A change to the permissions, to what is sent or to who receives it also changes [PRIVACY.md](./PRIVACY.md), [PRIVACY.zh-CN.md](./PRIVACY.zh-CN.md) and the page shown after installation. Raise the version in [consent.ts](./packages/contracts/src/consent.ts), so that users are asked again.
- **Stored data.** Before you change the settings, history, vocabulary, backup or sync format, read [how to change a stored format](./packages/contracts/samples/README.md).
- **No short time limits.** Do not treat "no answer within N milliseconds" from the browser or from our own pages as a failure: a busy computer reaches any short limit. Wait for the answer, and stop only when the user cancels or leaves. A limit is acceptable only if the other side may never answer and there is no event to wait for. Then a comment says why, and what happens afterwards must not report a false error. Limits for network requests, debouncing and hover delays are product decisions and not affected.
- **Schemas** use `zod/mini`. The full `zod` is much larger and not allowed.
- **Interface.** Follow the [style guide](./apps/extension/src/ui/STYLE-GUIDE.md): colors, sizes and controls come from `apps/extension/src/ui`. Every text exists in English and Simplified Chinese. Check a change in both themes and both languages, and add screenshots to the pull request.
- **Comments** say why, not what.

### Size

Scripts that run in every web page and the service worker have to stay small. `pnpm check:bundle` fails above these limits:

| Script | Limit (gzip) |
| --- | --- |
| Service worker | 56 KiB |
| Content script on every page | 25 KiB |
| Card, first load | 125 KiB |
| Side panel, first load | 200 KiB |
| Area selection | 90 KiB |
| All scripts together | 2.2 MiB, not compressed |

Scripts loaded on demand have their own limits in [check-bundle.mjs](./scripts/check-bundle.mjs). If you reach a limit, first look for a duplicate, for a module that does not belong there, or for a part that can load later. Raising a limit needs agreement in an issue.

## Tests

- Add a test that fails without your change.
- Tests must not depend on real time. Read the [rules for tests](./apps/extension/e2e/README.md) before you write one that waits, stops or times out.
- E2E tests use local servers only. No real provider is contacted.

## Dependencies

- Shared versions are in the catalog in [pnpm-workspace.yaml](./pnpm-workspace.yaml); packages refer to them with `catalog:`.
- Dependabot suggests updates once a month, for versions that have been out for at least seven days. Avoid new dependencies where a few lines are enough.
- The build writes the licenses of everything it bundles into the package and stops if a text is missing. Then add the original text to `apps/extension/third-party/`, as the error message explains.

## Pull requests

- Keep each one to a single topic and describe what changes for the user.
- Add an entry under `Unreleased` in [CHANGELOG.md](./CHANGELOG.md) if users will notice the change.
- Do not change the version; that is part of a release.

## Releases

For maintainers. The version is only in `apps/extension/package.json`.

1. Set the version, rename `Unreleased` in `CHANGELOG.md` to `[version] - date`, and commit.
2. Run `pnpm release:package`. If it updates the model catalog, review the report, commit and run it again. `--rehearse` tries everything without these conditions.
3. Push the tag `v<version>`. GitHub then runs all checks, builds the package and creates a draft release.
4. Test the package from the draft and upload that same file to the stores. Publish the release when the stores have approved it.

If the test finds a problem, fix it, delete the draft and the tag, and continue from step 2.
