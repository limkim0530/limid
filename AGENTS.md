# Instructions for coding agents

Read [CONTRIBUTING.md](./CONTRIBUTING.md) first. It has the setup, structure, rules, size limits and tests. This page only adds what agents often get wrong.

- Use `pnpm` and `pnpm exec`, not `npm` or `npx`.
- Check what your change affects: ESLint and the unit tests for the changed files, the type check of the package, `pnpm build && pnpm check:bundle` for extension code, and E2E tests for browser behavior. Say what you ran and what you did not.
- Do not make a check pass by raising a size limit, waiting longer, adding a retry, or skipping or weakening a test. Find the cause.
- Never rename the databases, and never change a published format sample or upgrade step: users would lose data.
- Do not correct model data in the generated catalog, because the next sync overwrites it. Corrections belong in [corrections.ts](./packages/model-capabilities/src/corrections.ts).
- In extension code, do not name a variable `storage` (WXT then bundles its storage library), and do not use top-level `await` in page entries (it makes every page larger).
- Do not change the version, and do not push, tag or publish unless you are asked to.
