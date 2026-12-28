// @ts-check
/**
 * Dependency-direction gate.
 *
 * Scans source imports per runtime boundary and fails on forbidden modules.
 * Deliberately dependency-free so it runs before/without the ESLint toolchain.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { checkUiStyles } from './check-ui-style.mjs'

const root = process.cwd()

/** @type {Array<{ name: string; roots: string[]; forbidden: RegExp[]; forbiddenRelative?: RegExp[]; exclude?: RegExp[] }>} */
const boundaries = [
    {
        name: 'markdown-lexer',
        roots: ['apps/extension/src/features/markdown/lex-markdown.ts', 'apps/extension/src/features/markdown/math-tokens.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^zod(\/|$)/, /^@limid\//, /^@floating-ui\//],
        forbiddenRelative: [/platform\//, /src\/background\//, /features\/(?!markdown\/)/, /i18n\//, /MarkdownView/, /renderers\//],
    },
    {
        name: 'contextual-lookup-ui',
        roots: ['apps/extension/src/features/contextual-lookup/mount-contextual-lookup-ui.ts', 'apps/extension/src/features/contextual-lookup/mount-page-context-preview.ts', 'apps/extension/src/features/contextual-lookup/display-selection.ts', 'apps/extension/src/features/contextual-lookup/contextual-lookup-messages.ts', 'apps/extension/src/features/contextual-lookup/auto-lookup-controller.ts', 'apps/extension/src/features/contextual-lookup/bind-lookup-gestures.ts', 'apps/extension/src/features/contextual-lookup/quick-display-lookup.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^zod(\/|$)/, /^@limid\//, /^marked(\/|$)/, /^@floating-ui\//],
        forbiddenRelative: [/platform\//, /src\/background\//, /features\/(selection|history|data|vocabulary|speech|providers|quick-translation|workbench)\//, /i18n\//],
    },
    {
        name: 'core',
        roots: ['packages/core/src'],
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^dexie(\/|$)/, /^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^@tauri-apps\//, /^marked(\/|$)/],
    },
    {
        name: 'contracts',
        roots: ['packages/contracts/src'],
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^dexie(\/|$)/, /^@limid\//, /^marked(\/|$)/],
    },
    {
        name: 'model-capabilities',
        roots: ['packages/model-capabilities/src'],
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^dexie(\/|$)/, /^@limid\/provider-clients/, /^marked(\/|$)/],
    },
    {
        name: 'provider-clients',
        roots: ['packages/provider-clients/src'],
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^dexie(\/|$)/, /^marked(\/|$)/],
    },
    {
        name: 'service-worker',
        roots: ['apps/extension/entrypoints/background.ts', 'apps/extension/entrypoints/translation-runtime.ts', 'apps/extension/entrypoints/sync-runtime.ts', 'apps/extension/entrypoints/backup-runtime.ts', 'apps/extension/src/background', 'apps/extension/src/platform/webdav'],
        // The models.dev mapper stays out of the worker: Options maps, the worker only validates.
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^katex(\/|$)/, /^tesseract\.js/, /^@floating-ui\//, /^marked(\/|$)/, /^@limid\/model-capabilities\/remote/],
        forbiddenRelative: [/features\/session-navigation/, /features\/catalog/, /features\/quick-translation/, /features\/selection/, /features\/history/, /features\/vocabulary/, /features\/speech/, /features\/markdown/, /features\/translation/, /features\/sites/, /features\/appearance/, /features\/data/, /features\/settings/, /features\/workbench/, /features\/errors/, /features\/(ocr|region-capture)\//, /platform\/chrome\/runtime/, /platform\/web-speech/, /i18n\/react/, /i18n\/messages\/(common|quick|sidepanel|options|kernel)/, /i18n\/language-names/, /i18n\/describe-error/, /i18n\/format-time/],
    },
    {
        // Site rules and their matcher stay in the worker and the Options page; pages only get a boolean.
        // The Selection settings section (React) shares the feature directory but is Options-only.
        name: 'content-kernel',
        roots: ['apps/extension/entrypoints/content.ts', 'apps/extension/src/features/selection', 'apps/extension/src/platform/chrome/runtime'],
        exclude: [/features[\\/]selection[\\/]options[\\/]/],
        forbidden: [/^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^@limid\/core\/sites/, /^dexie(\/|$)/, /^react(\/|$)/, /^react-dom(\/|$)/, /^marked(\/|$)/],
        forbiddenRelative: [/features\/session-navigation/, /quick-translation\/(quick-navigation|quick-display-store|quick-contextual-lookup|QuickContextualLookupControls)/, /platform\/chrome\/storage/, /platform\/chrome\/permissions/, /src\/background\//, /features\/providers/, /provider-models-client/, /features\/catalog/, /catalog-client/, /features\/history/, /features\/vocabulary\//, /vocabulary-highlight\/(?!highlight-switch$|vocabulary-highlight-api$)/, /features\/markdown/, /features\/sites/, /features\/data/, /features\/settings/, /features\/workbench/, /features\/errors/, /features\/(ocr|region-capture)\//, /selection\/options/, /i18n\/react/, /i18n\/messages\/(common|quick|sidepanel|options|worker)/, /i18n\/language-names/, /i18n\/describe-error/, /i18n\/format-time/],
    },
    {
        name: 'session-navigation-events',
        roots: ['apps/extension/src/features/session-navigation'],
        forbidden: [/./],
        forbiddenRelative: [/./],
    },
    {
        // The Quick UI may only use the collect / lookup / forget client; the list and panel are page-only.
        name: 'quick-ui',
        roots: ['apps/extension/entrypoints/quick-ui.ts', 'apps/extension/src/features/quick-translation'],
        forbidden: [/^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^@limid\/core\/sites/, /^dexie(\/|$)/, /^marked(\/|$)/],
        forbiddenRelative: [/platform\/chrome\/storage/, /platform\/chrome\/permissions/, /src\/background\//, /features\/catalog/, /catalog-client/, /features\/history/, /history-client/, /\/vocabulary-client/, /VocabularyPanel/, /use-vocabulary/, /VocabularySettingsSection/, /features\/sites/, /features\/data/, /features\/settings/, /features\/workbench/, /features\/(ocr|region-capture)\//, /i18n\/messages\/(sidepanel|options|worker|kernel)/, /i18n\/language-names/],
    },
    {
        // Markdown renderer: `marked` may only be imported here, and it stays free of storage, permissions, history and provider clients.
        name: 'markdown',
        roots: ['apps/extension/src/features/markdown'],
        forbidden: [/^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^dexie(\/|$)/],
        forbiddenRelative: [/platform\/chrome\/storage/, /platform\/chrome\/permissions/, /src\/background\//, /features\/history/, /history-client/],
    },
    {
        name: 'appearance-helpers',
        roots: ['apps/extension/src/features/appearance/appearance-values.ts', 'apps/extension/src/features/appearance/accent-colors.ts', 'apps/extension/src/features/appearance/apply-appearance.ts'],
        forbidden: [/^react(\/|$)/, /^react-dom(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^zod(\/|$)/, /^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^dexie(\/|$)/, /^marked(\/|$)/],
        forbiddenRelative: [/platform\//, /i18n\//, /AppearanceSettingsSection/, /features\/sites/, /features\/data/, /src\/background\//],
    },
    {
        name: 'word-hover-ui',
        roots: ['apps/extension/src/features/word-hover/mount-word-hover-ui.ts', 'apps/extension/src/features/word-hover/word-hit-target.ts', 'apps/extension/src/features/word-hover/word-hover-state.ts', 'apps/extension/src/features/word-hover/word-hover-messages.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^zod(\/|$)/, /^@limid\/(contracts|provider-clients|model-capabilities)/, /^marked(\/|$)/, /^@floating-ui\//],
        forbiddenRelative: [/platform\/chrome\/(storage|permissions)/, /platform\/web-speech/, /src\/background\//, /features\/(selection|history|data|vocabulary|speech)\//, /dictionary\/build-/],
    },
    {
        // The page script asks the worker; it never sees the vocabulary, the matcher or a schema. The
        // two exceptions are types only: ESLint checks that, and the bundle gate rejects their code.
        name: 'vocabulary-highlight',
        roots: ['apps/extension/src/features/vocabulary-highlight'],
        forbidden: [/^(?!@limid\/contracts$)/],
        forbiddenRelative: [/^\.\.\/(?!\.\.\/platform\/chrome\/runtime\/runtime-request-client$)/],
    },
    {
        name: 'output-rendering',
        roots: ['apps/extension/src/features/translation/output-rendering.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^@wxt-dev\//, /^zod(\/|$)/, /^@limid\/(core|provider-clients|model-capabilities)/, /^dexie(\/|$)/, /^marked(\/|$)/],
        forbiddenRelative: [/./],
    },
    {
        name: 'card-sizing-ui',
        roots: ['apps/extension/src/features/quick-translation/mount-card-sizing-ui.ts', 'apps/extension/src/features/quick-translation/card-sizing.ts', 'apps/extension/src/features/quick-translation/card-sizing-messages.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^zod(\/|$)/, /^@limid\//, /^marked(\/|$)/, /^@floating-ui\//],
        forbiddenRelative: [/platform\//, /src\/background\//, /features\/(?!quick-translation\/)/, /i18n\//],
    },
    {
        name: 'append-discovered-models',
        roots: ['apps/extension/src/features/providers/append-discovered-models.ts'],
        forbidden: [/^react(-dom)?(\/|$)/, /^wxt(\/|$)/, /^zod(\/|$)/, /^@limid\/(core|provider-clients|model-capabilities)/],
        forbiddenRelative: [/./],
    },
    {
        // Web Speech adapter is page-only; it must stay free of storage, secrets and the worker.
        name: 'web-speech',
        roots: ['apps/extension/src/platform/web-speech', 'apps/extension/src/features/speech'],
        forbidden: [/^@limid\/provider-clients/, /^@limid\/model-capabilities/, /^dexie(\/|$)/],
        forbiddenRelative: [/platform\/chrome\/storage/, /platform\/chrome\/permissions/, /src\/background\//],
    },
]

// Page controls never enter pure business, injected UI or independent renderers.
for (const boundary of boundaries) {
    if (boundary.name !== 'web-speech') {
        boundary.forbidden.push(/^@radix-ui\//)
        boundary.forbiddenRelative?.push(/ui\/page-controls\//)
    }
    if (['service-worker', 'content-kernel'].includes(boundary.name)) boundary.forbiddenRelative?.push(/features\/contextual-lookup\//)
    if (boundary.name === 'quick-ui') boundary.forbiddenRelative?.push(/contextual-lookup\/(mount-contextual-lookup-ui|mount-page-context-preview|auto-lookup-controller|bind-lookup-gestures|display-selection|quick-display-lookup|contextual-lookup-messages)/, /selection\/page-context-(source|text)/)
}

const importPattern = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

/** @param {string} path */
function listFiles(path, pattern = /\.(ts|tsx)$/) {
    const stats = statSync(path)
    if (stats.isFile()) {
        return [path]
    }
    /** @type {string[]} */
    const out = []
    for (const entry of readdirSync(path)) {
        if (entry === 'node_modules') continue
        const full = join(path, entry)
        if (statSync(full).isDirectory()) {
            out.push(...listFiles(full, pattern))
        } else if (pattern.test(entry)) {
            out.push(full)
        }
    }
    return out
}

let failures = 0
for (const boundary of boundaries) {
    for (const rootPath of boundary.roots) {
        for (const file of listFiles(join(root, rootPath))) {
            if (/\.test\.tsx?$/.test(file) || file.includes(`${sep}test-utils${sep}`) || boundary.exclude?.some((rule) => rule.test(file))) {
                continue
            }
            const source = readFileSync(file, 'utf8')
            for (const match of source.matchAll(importPattern)) {
                const specifier = match[1] ?? match[2]
                if (!specifier) {
                    continue
                }
                const isRelative = specifier.startsWith('.') || specifier.startsWith('/')
                const rules = isRelative ? boundary.forbiddenRelative ?? [] : boundary.forbidden
                for (const rule of rules) {
                    if (rule.test(specifier)) {
                        failures += 1
                        console.error(`[${boundary.name}] ${relative(root, file)} imports forbidden "${specifier}"`)
                    }
                }
            }
        }
    }
}

// The i18n core (locale, translator, catalogs) stays free of React so the kernel and the worker can share it.
for (const file of listFiles(join(root, 'apps/extension/src/i18n'))) {
    if (/\.test\.tsx?$/.test(file) || file.endsWith('react.tsx')) continue
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(importPattern)) {
        const specifier = match[1] ?? match[2]
        if (specifier && /^react(-dom)?(\/|$)/.test(specifier)) {
            failures += 1
            console.error(`[i18n] ${relative(root, file)} imports "${specifier}"; only i18n/react.tsx may depend on React`)
        }
    }
}

// Presentation engines stay within their adapters.
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints', 'packages']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file)) continue
        const path = file.replace(/\\/g, '/')
        const source = readFileSync(file, 'utf8')
        for (const match of source.matchAll(importPattern)) {
            const specifier = match[1] ?? match[2]
            if (specifier && /^@radix-ui\//.test(specifier) && !path.endsWith('apps/extension/src/ui/page-controls/PageSelect.tsx')) {
                failures += 1
                console.error('[page-controls] ' + relative(root, file) + ' imports Radix outside PageSelect')
            }
            if (specifier && (/tesseract/.test(specifier) || /\/ocr\//.test(specifier)
                // The area overlay recognizes on its own page with the same local engine.
                && !path.includes('/features/ocr/') && !path.includes('/entrypoints/sidepanel/') && !path.includes('/features/region-capture/')
                && !(path.endsWith('/entrypoints/ocr-worker.ts') && specifier.endsWith('/ocr/engine')))) {
                failures += 1
                console.error(`[ocr] unexpected import in ${path}`)
            }
            if (specifier && /^marked(\/|$)/.test(specifier) && !path.includes('apps/extension/src/features/markdown/')) {
                failures += 1
                console.error(`[markdown] ${relative(root, file)} imports "marked" outside features/markdown`)
            }
            if (specifier && /^(katex|lowlight|highlight\.js)(\/|$)/.test(specifier) && !path.includes('apps/extension/src/features/markdown/renderers/')) {
                failures += 1
                console.error(`[renderers] ${relative(root, file)} imports "${specifier}" outside features/markdown/renderers`)
            }
        }
    }
}

// The model catalog is read from the package at run time; importing it would compile it into a script.
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints', 'packages']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file)) continue
        for (const match of readFileSync(file, 'utf8').matchAll(importPattern)) {
            const specifier = match[1] ?? match[2]
            if (specifier && (specifier === '@limid/model-capabilities/catalog.json' || /generated\/catalog\.json$/.test(specifier))) {
                failures += 1
                console.error(`[model-catalog] ${relative(root, file)} imports the generated catalog; use createPackagedCatalog()`)
            }
        }
    }
}

// Only `zod/mini` (and `zod/locales` for messages) may be imported: classic `zod` is not tree-shakable and
// would put its full method surface and JSON Schema generator back into the Service Worker.
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints', 'packages']) {
    for (const file of listFiles(join(root, rootPath))) {
        const source = readFileSync(file, 'utf8')
        for (const match of source.matchAll(importPattern)) {
            const specifier = match[1] ?? match[2]
            if (specifier && /^zod(\/|$)/.test(specifier) && specifier !== 'zod/mini' && specifier !== 'zod/locales') {
                failures += 1
                console.error(`[zod] ${relative(root, file)} imports "${specifier}"; use "zod/mini" (messages: "zod/locales")`)
            }
        }
    }
}

// No HTML-string rendering anywhere in the extension UI. The only allowed
// `innerHTML` is the kernel trigger button's constant SVG in content.ts.
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/.test.tsx?$/.test(file)) continue
        const source = readFileSync(file, 'utf8')
        if (/dangerouslySetInnerHTML/.test(source)) {
            failures += 1
            console.error(`[html] ${relative(root, file)} uses dangerouslySetInnerHTML`)
        }
        if (/\b(inner|outer)HTML\b/.test(source) && !file.endsWith(`entrypoints${sep}content.ts`)) {
            failures += 1
            console.error(`[html] ${relative(root, file)} assigns innerHTML/outerHTML`)
        }
    }
}

// Secrets must never be referenced from the content kernel or quick UI.
for (const rootPath of ['apps/extension/entrypoints/content.ts', 'apps/extension/entrypoints/quick-ui.ts', 'apps/extension/src/features/selection', 'apps/extension/src/features/quick-translation', 'apps/extension/src/features/translation']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file)) {
            continue
        }
        const source = readFileSync(file, 'utf8')
        if (/\bapiKey\b/.test(source)) {
            failures += 1
            console.error(`[content] ${relative(root, file)} references apiKey`)
        }
    }
}

// Protocol adapters are wired in exactly one place: only the worker's gateway factory and provider resolver
// may import protocol sub-paths. Everything else uses `provider-clients/shared`.
const protocolImport = /^@limid\/provider-clients\/(openai-chat|openai-responses|anthropic-messages|gemini)$/
const protocolImportAllowed = new Set(['apps/extension/src/background/create-chat-gateway.ts', 'apps/extension/src/background/resolve-provider.ts'].map((p) => join(root, p)))
for (const rootPath of ['apps/extension/entrypoints', 'apps/extension/src']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file) || file.includes(`${sep}test-utils${sep}`) || protocolImportAllowed.has(file)) {
            continue
        }
        const source = readFileSync(file, 'utf8')
        for (const match of source.matchAll(importPattern)) {
            const specifier = match[1] ?? match[2]
            if (specifier && protocolImport.test(specifier)) {
                failures += 1
                console.error(`[protocol-wiring] ${relative(root, file)} imports "${specifier}"; protocol adapters are only wired in create-chat-gateway.ts`)
            }
            if (specifier === '@limid/provider-clients/models' && !file.endsWith(`${sep}background${sep}provider-models-handler.ts`)) {
                failures += 1
                console.error(`[models-wiring] ${relative(root, file)} imports Worker-only model discovery`)
            }
        }
    }
}

// Browser entry points (context menu, keyboard commands) are registered only by the worker.
for (const rootPath of ['apps/extension/entrypoints/content.ts', 'apps/extension/entrypoints/quick-ui.ts', 'apps/extension/entrypoints/options', 'apps/extension/entrypoints/sidepanel', 'apps/extension/src/features', 'apps/extension/src/platform']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file)) {
            continue
        }
        const source = readFileSync(file, 'utf8')
        for (const api of ['chrome.contextMenus', 'chrome.commands', 'browser.contextMenus', 'browser.commands']) {
            if (source.includes(api)) {
                failures += 1
                console.error(`[worker-only] ${relative(root, file)} references ${api}`)
            }
        }
    }
}

// Production code never branches on hardcoded UI locale literals; use CatalogSet / Record<Locale, ...>.
const localeBranchPattern = /\blocale\s*[!=]==\s*['"](?:en|zh-CN)['"]|['"](?:en|zh-CN)['"]\s*[!=]==\s*locale\b|[!=]==\s*['"]zh-CN['"]|['"]zh-CN['"]\s*[!=]==/
const localeResolver = join(root, 'apps/extension/src/i18n/locale.ts')
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints']) {
    for (const file of listFiles(join(root, rootPath))) {
        if (/\.test\.tsx?$/.test(file) || file.includes(`${sep}test-utils${sep}`) || file === localeResolver) {
            continue
        }
        const lines = readFileSync(file, 'utf8').split(/\r?\n/)
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index] ?? ''
            if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue
            if (localeBranchPattern.test(line)) {
                failures += 1
                console.error(`[i18n-branch] ${relative(root, file)}:${index + 1} compares a hardcoded UI locale; use CatalogSet or Record<Locale, ...>`)
            }
        }
    }
}

// One palette for every surface. The selection trigger keeps its own small Kernel style.
const paletteVariable = /--(?:ai-(?:bg|fg|border|muted|inset|accent|accent-hover|on-accent|focus)|surface|text|muted|line|inset|accent|accent-hover|on-accent|focus)\s*:\s*(?:#[\da-f]|(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\(|white\b|black\b)/i
const paletteOwners = [join(root, 'apps/extension/src/ui/palette.css'), join(root, 'apps/extension/src/features/selection/trigger.css')]
for (const rootPath of ['apps/extension/src', 'apps/extension/entrypoints']) {
    for (const file of listFiles(join(root, rootPath), /\.css$/)) {
        if (paletteOwners.includes(file)) continue
        readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, index) => {
            if (!paletteVariable.test(line)) return
            failures += 1
            console.error(`[palette] ${relative(root, file)}:${index + 1} gives a core colour a literal value; use src/ui/palette.css`)
        })
    }
}

// Design tokens and style consistency (apps/extension/src/ui/STYLE-GUIDE.md).
for (const violation of checkUiStyles(root)) {
    failures += 1
    console.error(`[ui-style] ${violation.file}:${violation.line} ${violation.message}`)
}

if (failures > 0) {
    console.error(`\nDependency boundary check failed with ${failures} violation(s).`)
    process.exit(1)
}
console.log('Dependency boundaries OK.')
