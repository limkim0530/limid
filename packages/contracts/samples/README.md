# Samples of stored formats

One sample for each version of each format that users keep: settings, history, vocabulary, backup files, sync files and the consent record. All fields are filled in. The `.schema.json` files describe the structure and are generated.

The tests read every sample, upgrade it to the current version and check that nothing is lost. They also compare the schemas with the generated files, so a changed schema without a new version does not go unnoticed.

## Before the first release in the stores

Change the schema and the sample, then update the generated files:

```sh
pnpm exec vitest run --project contracts stored-formats -u
```

No new version and no upgrade step are needed.

## After it

Users have data in these formats. Never change or delete a published sample, its generated file or an upgrade step.

- **A new optional field:** keep the version. Add another entry with the field to the current sample, leave the existing entries as they are, and update the generated files.
- **Anything else:** raise the version in [stored-formats.ts](../src/stored-formats.ts), add the step from the previous version, and add a new sample.
- **The entries of the history or vocabulary change:** also raise the [database version](../../../apps/extension/src/platform/chrome/storage/indexeddb-database.ts) and rewrite the existing entries in a database step. If only the structure of the database changes, this step is enough.

A step works only with the old data it receives. It must not call code that may change later, or the result would be different in a few years.
