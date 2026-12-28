// @ts-check
/**
 * Updates the model catalog shipped with the extension from models.dev. Run before a release:
 *
 *   pnpm sync-catalog              download, merge and write
 *   pnpm sync-catalog --dry-run    report only
 *   pnpm sync-catalog --input api.json --fetched-at 2026-12-27T00:00:00.000Z
 *
 * Models are only added or updated. To drop one, delete its line from the catalog by hand.
 * Runs the TypeScript sources directly, which needs Node.js 22.18 or later.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { 'input': { type: 'string' }, 'fetched-at': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } })
if ((args.input === undefined) !== (args['fetched-at'] === undefined)) throw Error('--input and --fetched-at go together: the time decides which data is newer.')

// Our sources import each other without a file extension, as the bundler allows.
registerHooks({
    resolve: (specifier, context, next) => next(context.parentURL?.endsWith('.ts') && /^\.\.?\//.test(specifier) && !/\.(ts|json)$/.test(specifier) ? `${specifier}.ts` : specifier, context),
})
const source = new URL('../packages/model-capabilities/src/', import.meta.url)
const { mapModelsDevCatalog, MODELS_DEV_URL } = await import(new URL('remote/models-dev.ts', source).href)
const { formatCatalog, mergeCatalog } = await import(new URL('remote/merge-catalog.ts', source).href)

/** @returns {Promise<{ json: unknown, fetchedAt: string }>} */
async function read() {
    if (args.input !== undefined && args['fetched-at'] !== undefined) return { json: JSON.parse(readFileSync(args.input, 'utf8')), fetchedAt: new Date(args['fetched-at']).toISOString() }
    const response = await fetch(MODELS_DEV_URL, { headers: { accept: 'application/json' } })
    if (!response.ok) throw Error(`models.dev answered with HTTP ${response.status}.`)
    return { json: await response.json(), fetchedAt: new Date().toISOString() }
}

const file = fileURLToPath(new URL('generated/catalog.json', source))
const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
const { json, fetchedAt } = await read()
const mapped = mapModelsDevCatalog(json, { fetchedAt })
if (!mapped.ok) throw Error(`models.dev has an unexpected shape:\n${mapped.issues.join('\n')}`)
const { catalog, report } = mergeCatalog(previous, mapped.snapshot)

/** @param {string} title @param {string[]} names */
const list = (title, names) => console.log(`${title}: ${names.length}${names.map((name) => `\n  ${name}`).join('')}`)
list('Added', report.added)
list('Updated', report.updated)
list('Kept, no longer on models.dev', report.kept)
const advice = { missing: 'not on models.dev, still needed', different: 'models.dev differs, still needed', same: 'models.dev agrees now, delete it from corrections.ts' }
list('Corrections', report.corrections.map((/** @type {{ name: string, upstream: keyof typeof advice }} */ { name, upstream }) => `${name}: ${advice[upstream]}`))
console.log(`Total: ${catalog.catalog.entries.length} models, data of ${catalog.fetchedAt}`)

if (catalog === previous) console.log('Nothing changed, the file stays as it is.')
else if (args['dry-run']) console.log('Dry run, nothing written.')
else {
    writeFileSync(file, formatCatalog(catalog))
    console.log(`Written: ${file}`)
}
