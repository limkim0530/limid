// @ts-check
/**
 * Bundle budget gate.
 *
 * Measures gzip size of the production build outputs and scans the service
 * worker and content kernel for libraries that must never reach them.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { LICENSE_FILE, NOTICES_FILE, bundledModules, ownLicense, thirdPartyNotices } from './third-party-notices.mjs'

const outDir = join(process.cwd(), 'apps/extension/.output/chrome-mv3')
if (!existsSync(outDir)) {
    console.error(`Build output not found at ${outDir}. Run "pnpm build" first.`)
    process.exit(1)
}

/** @type {Map<string, {file: string, imports: string[], dynamicImports: string[], isEntry: boolean, modules: {id: string, bytes: number}[]}>} */
const graph = new Map()
const metadataDir = join(outDir, 'build-meta')
if (!existsSync(metadataDir)) {
    console.error('Bundle dependency metadata is missing. Rebuild before checking budgets.')
    process.exit(1)
}
for (const file of readdirSync(metadataDir).filter((name) => name.endsWith('.json'))) {
    for (const chunk of JSON.parse(readFileSync(join(metadataDir, file), 'utf8'))) {
        graph.set(chunk.file, chunk)
    }
}

/** @param {string} entry */
function initialFiles(entry) {
    const files = new Set()
    /** @param {string} file */
    function visit(file) {
        if (files.has(file)) return
        const chunk = graph.get(file)
        if (!chunk) throw new Error(`Missing dependency metadata for ${file}`)
        files.add(file)
        for (const dependency of chunk.imports) visit(dependency)
    }
    visit(entry)
    return [...files]
}

const panelHtml = join(outDir, 'sidepanel.html')
const panelEntry = existsSync(panelHtml) ? readFileSync(panelHtml, 'utf8').match(/<script type="module"[^>]+src="\/?([^"]+\.js)"/)?.[1] : undefined
if (!panelEntry) {
    console.error('Side Panel entry script is missing.')
    process.exit(1)
}
// Area recognition overlay: an extension page framed into web pages; it owns its own OCR.
const regionHtml = join(outDir, 'region-capture.html')
const regionEntry = existsSync(regionHtml) ? readFileSync(regionHtml, 'utf8').match(/<script[^>]+src="\/?([^"]+\.js)"/)?.[1] : undefined
if (!regionEntry) {
    console.error('Area overlay entry script is missing.')
    process.exit(1)
}

/** Protocol wire markers that must never reach a page bundle. */
const protocolMarkers = [/chat\/completions/, /reasoning_effort/, /enable_thinking/, /thinking_budget/, /anthropic-version/, /x-goog-api-key/, /streamGenerateContent/, /budget_tokens/, /thinkingConfig/, /max_output_tokens/, /output_text\.delta/]

/**
 * The models.dev mapper and its input fields are Options-only: neither the worker nor any page bundle may carry the
 * download URL or the catalog's `reasoning_options` field, and pages never carry the card copy. The bare site name
 * is not a marker: the snapshot schema in contracts spells `source: 'models.dev'` as data, and that schema
 * legitimately reaches the worker (validation) and the Side Panel (settings schema).
 */
const catalogMapperMarkers = [/reasoning_options/, /models\.dev\/api\.json/]
const catalogPageMarkers = [...catalogMapperMarkers, /Model catalog/, /模型目录/]

/** Classic `zod` never returns: every schema is built with `zod/mini`. The classic `ZodType` prototype carries `toJSONSchema`; mini schemas do not. */
const zodClassicMarkers = [/toJSONSchema/]

/** `marked` lexer markers: the Markdown engine never enters the worker, the kernel or the Side Panel initial chunk. */
const markdownMarkers = [/codespan/, /lheading/]
const markdownLexerModules = [/node_modules\/marked\//, /features\/markdown\/(?:lex-markdown|math-tokens)\./]

/** Page-only vocabulary requests never reach the content kernel or the Quick UI. */
const vocabularyPageMarkers = [/vocabulary\.list/, /vocabulary\.clear/, /vocabulary\.stats/, /vocabulary\.sample/, /vocabulary\.review/, /vocabulary\.generation\.words/]
const vocabularyGenerationModules = [/packages\/core\/src\/vocabulary-generation\//, /features\/vocabulary\/(?:use-vocabulary-generation|VocabularyGeneration(?:Confirmation)?)\./]
const vocabularyGenerationUiModules = [/features\/vocabulary\/(?:use-vocabulary-generation|VocabularyGeneration(?:Confirmation)?)\./]
const vocabularyGenerationPromptModules = [/packages\/core\/src\/actions\/build-vocabulary-generation-prompt\./]
const vocabularyGenerationPromptMarkers = [/You are a language-learning writing assistant/, /one interesting, coherent short story/]
/** Dictionary display rules stay in the Worker; inline parsing and controls stay in the UI. */
const dictionaryPromptModules = [/packages\/core\/src\/dictionary\/(?:build-(?:contextual-)?dictionary-prompt|output-format)\./]
const inlineSpeechModules = [/packages\/core\/src\/speech\/parse-inline-speech\./, /features\/speech\/use-inline-result-speech\./, /features\/translation\/InlineSpeechButton\./, /features\/markdown\/inline-speech-anchors\./]

/** History management stays on extension pages; the numeric index and retention policy stay on the Worker. */
const historyPageMarkers = [/history\.list/, /history\.stats/, /history\.favorite/, /history\.delete/, /history\.clear/, /favorite_updatedAt_id/]
const historyKeyModules = [/platform\/chrome\/storage\/(?:history-dedupe-key|stored-history-item)\./]
const historyPolicyModules = [/packages\/core\/src\/history\//, /platform\/chrome\/storage\/indexeddb-(?:database|history-repository)\./, ...historyKeyModules]
const backupRuntimeModules = [/background\/(?:backup-snapshot-store|backup-snapshot-handler|backup-reminder-handler|backup-runtime)\./, /storage\/(?:indexeddb-backup-snapshot-reader|indexeddb-backup-changes|chrome-backup-reminder-repository)\./]
const syncModules = [/packages\/core\/src\/sync\//, /background\/sync\/(?!load-sync-runtime\.|sync-runtime-api\.)/, /platform\/webdav\//, /storage\/indexeddb-sync-state\./]
const historyPageModules = [/features\/history\//, /platform\/chrome\/runtime\/history-client\./]

/**
 * Site rules never reach a page bundle: neither the stored list (`sites.excluded`), nor the
 * schema and Options messages. The host-label validator regex (`{0,61}` survives minification)
 * is checked on the kernel only: `marked`, which the Quick UI and the Side Panel legitimately
 * bundle, uses the same DNS label pattern for e-mail autolinks. `site-policy.refresh` is only
 * ever sent by the worker; the kernel must recognise it, so it is forbidden in the Quick UI
 * alone.
 */
const siteRuleMarkers = [/sites\.excluded/, /Each site can be listed only once/, /Enter a host name such as example\.com/]
const siteMatcherModules = [/packages\/core\/src\/sites\//, /features\/sites\//]
const siteDisplayModules = [/sites\/display-site-pattern\./]

/** Appearance controls stay in Options; page bundles get only validated values and pure helpers. */
const appearanceMarkers = [/Follow the system setting/, /High contrast follows your system/, /跟随系统设置/, /Reduces spacing while keeping the text size and all controls/, /Colors adjust to keep text and controls readable/, /恢复默认颜色/]

/** Settings reset is Options-only: neither the request name nor the button copy reaches the kernel or the Quick UI. */
const resetMarkers = [/management\.settings\.reset/, /Reset all settings/, /重置全部设置/]

/**
 * Backup export / import is Options-only: the import batch messages and the Options copy never reach the kernel, the
 * Quick UI or the Side Panel initial chunk. The worker handles the messages, so only the file format identifier (which
 * belongs to the Options-side schema) is forbidden there.
 */
const backupMessageMarkers = [/history\.import/, /vocabulary\.import/, /backup\.snapshot\./]
const backupPageMarkers = [...backupMessageMarkers, /Export backup/, /导出备份/]
const backupFormatMarkers = [/limid-backup/]
const backupSnapshotModules = [/packages\/contracts\/src\/backup-(snapshot|limits)\./, /platform\/chrome\/runtime\/backup-client\./, /background\/backup-snapshot-(store|handler)\./, /storage\/indexeddb-backup-snapshot-reader\./, /features\/data\/backup\//]
/** Vocabulary learning encoding and copy stay in Options. */
const learningExportModules = [/features\/data\/backup\/(?:build-vocabulary-export|LearningExportSegment)\./]
const learningExportMarkers = [/limid-vocabulary-/, /Vocabulary learning export/, /生词学习导出/, /#separator:Tab/, /#html:false/]
backupPageMarkers.push(...learningExportMarkers)

/**
 * The Options "Selection and card" section never reaches a page bundle; pages only get the page policy's switches and
 * card preferences.
 */
const selectionMarkers = [/Also detect selections/, /同时检测输入框/, /Translate as soon as text is selected/, /选中文字后直接翻译/, /Pin new cards by default/, /新卡片默认固定/]

/**
 * Page bundles import types only from contracts and mirror the few constants they need: one value import would quietly
 * pull `zod/mini` and the schemas into the kernel or the Quick UI. The card geometry is Quick UI only.
 */
const contractsModules = [/packages\/contracts\/src\//, /node_modules\/zod\//]
const settingsUiModules = [/features\/settings\//]
const workbenchUiModules = [/features\/workbench\//]
const sessionNavigationModules = [/features\/session-navigation\//, /features\/quick-translation\/(quick-navigation|quick-display-store|quick-contextual-lookup|QuickContextualLookupControls)/]
const contextualPromptModules = [/packages\/core\/src\/dictionary\/build-contextual-dictionary-prompt\./]
const cardGeometryModules = [/features\/quick-translation\/card-position\./]

/** The model capability editor is Options-only; neither its copy nor the profile schema reaches a page bundle. */
const capabilityMarkers = [/Model capabilities/, /模型能力/]
const modelDiscoveryUiModules = [/features\/providers\/(?:use-provider-models|ProviderModelDiscovery|append-discovered-models)\./, /platform\/chrome\/runtime\/provider-models-client\./]
const modelDiscoveryModules = [/packages\/contracts\/src\/provider-models\./, /packages\/provider-clients\/src\/models\//, /background\/provider-models-handler\./, ...modelDiscoveryUiModules]
const modelDiscoveryMarkers = [/provider-models\.v1/, /provider-models\.start/, /Discover models/, /发现模型/]

/**
 * Message catalogs stay with their surfaces: Side Panel copy never enters the kernel or the Quick UI, Quick
 * UI / common copy never enters the kernel, and the worker only carries its two menu titles.
 */
// The explicit lookup wording is shared; actual workbench modules remain forbidden in Quick.
const sidepanelMarkers = [/A little more clarity/, /再清楚一点/]
const quickUiMarkers = [/Look up in context/, /Open in side panel/, /在侧边栏中打开/, /Invalid API key/, /API 密钥无效/, /Replace selection/, /替换原选区/]

/** The writeback target and its surrounding field value belong to the Kernel alone. */
const kernelSelectionModules = [/features\/selection\/selection-(snapshot|writeback)\./, /features\/selection\/page-context-(source|text)\./]
const writebackUiMarkers = [/Replace selection/, /替换原选区/]

/** Rendering engines are separately loaded scripts, never initial runtime dependencies. */
const optionalRendererModules = [/node_modules\/(?:katex|lowlight|highlight\.js)\//, /features\/markdown\/renderers\/(?:math|code)-renderer\./]

/**
 * Result rendering must never go through HTML strings. Only enforceable at
 * bundle level for the React-free bundles: react-dom itself carries the
 * property name. React bundles are covered by the source scan in
 * scripts/check-boundaries.mjs.
 */
const htmlStringMarkers = [/dangerouslySetInnerHTML/]

/** @type {Array<{ name: string; file: string; maxGzipKb: number; forbiddenMarkers?: RegExp[]; forbiddenModules?: RegExp[] }>} */
const wordHoverModules = [/features\/word-hover\/(?:mount-word-hover-ui|word-hit-target|word-hover-state|word-hover-messages)\./]
const recognitionModules = [/packages\/core\/src\/recognition\//]
const wordPromptModules = [/packages\/core\/src\/dictionary\/build-word-preview-prompt\./]
const contextualUiModules = [/features\/contextual-lookup\/(?:mount-contextual-lookup-ui|mount-result-selection-ui|result-selection|mount-page-context-preview|auto-lookup-controller|bind-lookup-gestures|display-selection|quick-display-lookup|contextual-lookup-messages|lookup-button-icon)\./]
const cardSizingModules = [/features\/quick-translation\/(?:mount-card-sizing-ui|card-sizing|card-sizing-messages)\./, /entrypoints\/card-sizing-ui\./]
const vocabularyHighlightModules = [/features\/vocabulary-highlight\/(?!highlight-switch\.|vocabulary-highlight-api\.)/, /entrypoints\/vocabulary-highlight\./]
/** Finding saved words in page text belongs to the worker. */
const vocabularyMatchModules = [/packages\/core\/src\/vocabulary-match\//]
const pageControlModules = [/node_modules\/@radix-ui\//, /ui\/page-controls\//]
const budgets = [
    {
        // Blocks the first paint of the settings page and the side panel.
        name: 'Page look (before first paint)', file: 'page-look.js', maxGzipKb: 3,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\//, /platform\//, /src\/background\//, /features\/(?!appearance\/)/, /i18n\/(?!locale\.)/],
        forbiddenMarkers: [/apiKey/, /indexedDB/, /chrome\.storage/, /innerHTML/],
    },
    {
        name: 'Card sizing UI (on demand)', file: 'card-sizing-ui.js', maxGzipKb: 12,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\//, /platform\//, /src\/background\//, /features\/(?!quick-translation\/)/, /features\/quick-translation\/(?!card-sizing(?:-ui-api|-messages)?\.|mount-card-sizing-ui\.)/],
        forbiddenMarkers: [/apiKey/, /indexedDB/, /speechSynthesis/, /SpeechSynthesisUtterance/, /permissions\.request/, /dangerouslySetInnerHTML/],
    },
    {
        name: 'Vocabulary highlight (on demand)', file: 'vocabulary-highlight.js', maxGzipKb: 6,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\//, /platform\//, /src\/background\//, /features\/(?!vocabulary-highlight\/)/, /i18n\//],
        forbiddenMarkers: [/apiKey/, /indexedDB/, /chrome\.storage/, /innerHTML/, /speechSynthesis/, /permissions\.request/, ...vocabularyPageMarkers],
    },
    {
        name: 'Translation runtime (Worker on demand)', file: 'translation-runtime.js', maxGzipKb: 6,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\/(?:provider-clients|model-capabilities)\//, /packages\/contracts\/src\/(?!language-code\.)/, /features\//, /platform\/chrome\/(?:storage|permissions|runtime)\//, ...dictionaryPromptModules],
        forbiddenMarkers: [/indexedDB/, /apiKey/, /speechSynthesis/, /SpeechSynthesisUtterance/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...protocolMarkers],
    },
    {
        name: 'Sync runtime (Worker on demand)', file: 'sync-runtime.js', maxGzipKb: 12,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\/model-capabilities\//, /packages\/contracts\/src\/(?!backup-limits\.|stored-formats\.)/, /features\//, /i18n\//, /platform\/chrome\/(?:permissions|runtime)\//, ...dictionaryPromptModules],
        forbiddenMarkers: [/speechSynthesis/, /SpeechSynthesisUtterance/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...protocolMarkers],
    },
    {
        name: 'Backup runtime (Worker on demand)', file: 'backup-runtime.js', maxGzipKb: 6,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\/(?:provider-clients|model-capabilities)\//, /packages\/contracts\/src\/(?!backup-limits\.|backup-snapshot-limits\.|stored-formats\.)/, /features\//, /i18n\//, /platform\/chrome\/(?:permissions|runtime)\//, ...dictionaryPromptModules],
        forbiddenMarkers: [/apiKey/, /speechSynthesis/, /SpeechSynthesisUtterance/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...protocolMarkers],
    },
    {
        name: 'Markdown lexer (on demand)', file: 'markdown-lexer.js', maxGzipKb: 32,
        forbiddenModules: [/node_modules\/(?:react|react-dom|zod)\//, /node_modules\/@floating-ui\//, /packages\//, /platform\//, /src\/background\//, /features\/(?!markdown\/)/, /features\/markdown\/(?:Markdown|Quick|Enhanced|inline-|renderers\/)/],
        forbiddenMarkers: [/apiKey/, /indexedDB/, /speechSynthesis/, /SpeechSynthesisUtterance/, /permissions\.request/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, /dangerouslySetInnerHTML/],
    },
    {
        name: 'Contextual lookup UI (on demand)', file: 'contextual-lookup-ui.js', maxGzipKb: 12,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod)\//, /node_modules\/@floating-ui\//, /packages\//, /platform\//, /src\/background\//, /features\/(?:speech|quick-translation|workbench)\//],
        forbiddenMarkers: [/apiKey/, /speechSynthesis/, /SpeechSynthesisUtterance/, /permissions\.request/, /indexedDB/, /dangerouslySetInnerHTML/],
    },
    {
        name: 'Service Worker',
        file: 'background.js',
        maxGzipKb: 56,
        forbiddenModules: [...kernelSelectionModules, ...optionalRendererModules, ...siteDisplayModules, ...historyPageModules, ...learningExportModules, ...settingsUiModules, ...workbenchUiModules, ...modelDiscoveryUiModules],
        // The injected area overlay mount may call `document.createElement` in the page; any other createElement (React DOM) stays forbidden.
        forbiddenMarkers: [/react-dom/i, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, /katex/i, /tesseract/i, /(?<!\bdocument\.)createElement\(/, /speechSynthesis/, /SpeechSynthesisUtterance/, ...markdownMarkers, ...htmlStringMarkers, ...appearanceMarkers, ...selectionMarkers, ...sidepanelMarkers, ...quickUiMarkers, ...catalogMapperMarkers, ...zodClassicMarkers, ...backupFormatMarkers, ...learningExportMarkers],
    },
    {
        name: 'Content Kernel',
        file: 'content-scripts/content.js',
        maxGzipKb: 25,
        forbiddenModules: [...optionalRendererModules, ...siteMatcherModules, ...contractsModules, ...cardGeometryModules, ...historyPolicyModules, ...historyPageModules, ...backupSnapshotModules, ...learningExportModules, ...settingsUiModules, ...workbenchUiModules, ...contextualPromptModules, ...modelDiscoveryModules],
        forbiddenMarkers: [/react-dom/i, /apiKey/, /dexie/i, /indexedDB\.open/, ...historyPageMarkers, ...vocabularyPageMarkers, ...siteRuleMarkers, ...appearanceMarkers, ...resetMarkers, ...selectionMarkers, ...capabilityMarkers, ...sidepanelMarkers, ...quickUiMarkers, /\{0,61\}/, /contextMenus/, ...protocolMarkers, ...catalogPageMarkers, ...markdownMarkers, ...htmlStringMarkers, ...zodClassicMarkers, ...backupPageMarkers, ...backupFormatMarkers],
    },
    {
        name: 'Quick UI',
        file: 'quick-ui.js',
        maxGzipKb: 125,
        forbiddenModules: [...kernelSelectionModules, ...optionalRendererModules, ...siteMatcherModules, ...contractsModules, ...historyPolicyModules, ...historyPageModules, ...backupSnapshotModules, ...learningExportModules, ...settingsUiModules, ...workbenchUiModules, ...contextualPromptModules, ...modelDiscoveryModules],
        forbiddenMarkers: [/apiKey/, /dexie/i, /indexedDB\.open/, ...historyPageMarkers, ...vocabularyPageMarkers, ...siteRuleMarkers, ...appearanceMarkers, ...resetMarkers, ...selectionMarkers, ...capabilityMarkers, ...sidepanelMarkers, /site-policy\.refresh/, /contextMenus/, ...protocolMarkers, ...catalogPageMarkers, ...zodClassicMarkers, ...backupPageMarkers, ...backupFormatMarkers],
    },
    {
        name: 'Side Panel (initial)',
        file: panelEntry,
        maxGzipKb: 200,
        forbiddenModules: [...kernelSelectionModules, ...optionalRendererModules, ...historyPolicyModules, ...backupSnapshotModules, ...learningExportModules, ...modelDiscoveryModules],
        forbiddenMarkers: [/contextMenus/, ...writebackUiMarkers, ...protocolMarkers, ...catalogPageMarkers, ...markdownMarkers, ...capabilityMarkers, ...zodClassicMarkers, ...backupPageMarkers, ...backupFormatMarkers],
    },
    {
        name: 'Area overlay',
        file: regionEntry,
        maxGzipKb: 90,
        // Schema modules stay out: zod in the chunk all pages share keeps Worker-only unions alive in the Side Panel.
        forbiddenModules: [...kernelSelectionModules, ...optionalRendererModules, ...siteMatcherModules, ...historyPolicyModules, ...historyPageModules, ...backupSnapshotModules, ...learningExportModules, ...settingsUiModules, ...workbenchUiModules, ...modelDiscoveryModules, ...contextualPromptModules, /features\/(?:quick-translation|markdown|history|vocabulary|sites|data)\//, /node_modules\/(?:marked|zod)\//, /packages\/contracts\/src\/(?!translation-limits\.)/],
        forbiddenMarkers: [/apiKey/, /dexie/i, /indexedDB\.open/, /contextMenus/, ...protocolMarkers, ...catalogPageMarkers, ...zodClassicMarkers, ...historyPageMarkers, ...vocabularyPageMarkers, ...siteRuleMarkers, ...backupPageMarkers, ...backupFormatMarkers, ...sidepanelMarkers],
    },
    {
        name: 'Word lookup (on demand)', file: 'word-hover-ui.js', maxGzipKb: 24,
        forbiddenModules: [/node_modules\/(?:react|react-dom|marked|zod|@floating-ui)\//, /packages\/(?:contracts|provider-clients|model-capabilities)\//, /platform\/chrome\/(?:storage|permissions)\//, /platform\/web-speech\//, /src\/background\//, /features\/(?:selection|history|data|vocabulary|speech)\//, ...wordPromptModules],
        forbiddenMarkers: [/apiKey/, /indexedDB/, /speechSynthesis/, /SpeechSynthesisUtterance/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...protocolMarkers, ...backupPageMarkers, ...historyPageMarkers, ...vocabularyPageMarkers],
    },
    {
        name: 'Math renderer (on demand)', file: 'math-renderer.js', maxGzipKb: 100,
        forbiddenMarkers: [/apiKey/, /indexedDB\.open/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...learningExportMarkers],
        forbiddenModules: [/node_modules\/(?:react|react-dom|lowlight|highlight\.js)\//, ...learningExportModules],
    },
    {
        name: 'Code renderer (on demand)', file: 'code-renderer.js', maxGzipKb: 50,
        forbiddenMarkers: [/apiKey/, /indexedDB\.open/, /__REACT_DEVTOOLS_GLOBAL_HOOK__/, ...learningExportMarkers],
        forbiddenModules: [/node_modules\/(?:react|react-dom|katex)\//, ...learningExportModules],
    },
]
// Only the settings page and the sync encrypt and open API keys (113).
for (const budget of budgets) {
    budget.forbiddenModules?.push(/features\/data\/backup\/key-envelope\./)
    if (budget.file !== 'sync-runtime.js') budget.forbiddenModules?.push(/platform\/crypto\//)
}
for (const budget of budgets.filter(budget => ['Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name))) budget.forbiddenMarkers?.push(...modelDiscoveryMarkers)
for (const budget of budgets) {
    if (budget.name !== 'Side Panel (initial)') budget.forbiddenModules?.push(...pageControlModules)
    if (['Service Worker', 'Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name)) budget.forbiddenModules?.push(...markdownLexerModules, /entrypoints\/markdown-lexer\./)
    if (budget.name === 'Quick UI') budget.forbiddenModules?.push(/features\/markdown\/MarkdownView\./, /features\/translation\/ResultView\./)
    if (['Service Worker', 'Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name)) budget.forbiddenModules?.push(...contextualUiModules)
    if (['Service Worker', 'Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name)) budget.forbiddenModules?.push(...cardSizingModules)
    if (['Service Worker', 'Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name)) budget.forbiddenModules?.push(...wordHoverModules)
    if (['Service Worker', 'Content Kernel', 'Quick UI', 'Side Panel (initial)'].includes(budget.name)) budget.forbiddenModules?.push(...vocabularyHighlightModules)
    if (budget.name !== 'Service Worker') budget.forbiddenModules?.push(...vocabularyMatchModules)
    if (budget.name === 'Content Kernel') budget.forbiddenModules?.push(/features\/word-hover\//)
    if (budget.name !== 'Service Worker' && budget.name !== 'Translation runtime (Worker on demand)') budget.forbiddenModules?.push(...wordPromptModules)
    if (budget.name !== 'Service Worker') {
        budget.forbiddenModules?.push(...vocabularyGenerationPromptModules)
        budget.forbiddenMarkers?.push(...vocabularyGenerationPromptMarkers)
    }
    if (['Content Kernel', 'Quick UI'].includes(budget.name)) budget.forbiddenModules?.push(...vocabularyGenerationModules)
    if (budget.name === 'Service Worker') budget.forbiddenModules?.push(...vocabularyGenerationUiModules)
    if (['Service Worker', 'Content Kernel', 'Math renderer (on demand)', 'Code renderer (on demand)'].includes(budget.name)) budget.forbiddenModules?.push(...inlineSpeechModules)
    if (['Service Worker', 'Content Kernel'].includes(budget.name)) budget.forbiddenModules?.push(...sessionNavigationModules)
}

/** @param {string} dir */
function walk(dir) {
    /** @type {string[]} */
    const out = []
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) {
            out.push(...walk(full))
        } else {
            out.push(full)
        }
    }
    return out
}

let failed = false
/** @type {{web_accessible_resources?: {resources: string[]}[]}} */
const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
if (['translation-runtime.js', 'sync-runtime.js', 'backup-runtime.js', 'model-catalog.json', NOTICES_FILE].some(file => manifest.web_accessible_resources?.some(group => group.resources.some(resource =>
    new RegExp('^' + resource.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(file))))) {
    console.error('The private Worker runtimes, the model catalog and the notices must not be web accessible.')
    failed = true
}
for (const chunk of graph.values()) {
    if (chunk.file !== 'background.js' && chunk.modules.some((module) => module.bytes > 0 && [...historyKeyModules, ...vocabularyGenerationPromptModules, ...dictionaryPromptModules, ...(chunk.file === 'translation-runtime.js' ? [] : wordPromptModules)].some((rule) => rule.test(module.id.replace(/\\/g, '/'))))) {
        console.error(`Worker-only history or prompt module reached ${chunk.file}`)
        failed = true
    }
    // The recognition prompt travels with the on-demand script that sends the picture.
    if (chunk.file !== 'translation-runtime.js' && chunk.modules.some((module) => module.bytes > 0 && recognitionModules.some((rule) => rule.test(module.id.replace(/\\/g, '/'))))) {
        console.error(`Recognition prompt reached ${chunk.file}`)
        failed = true
    }
    // Merging, WebDAV requests and the sync state live in the on-demand script alone.
    if (chunk.file !== 'sync-runtime.js' && chunk.modules.some((module) => module.bytes > 0 && syncModules.some((rule) => rule.test(module.id.replace(/\\/g, '/'))))) {
        console.error(`Sync code reached ${chunk.file}`)
        failed = true
    }
    // The export and the reminder are rare; their code left the startup file to make room.
    if (chunk.file !== 'backup-runtime.js' && chunk.modules.some((module) => module.bytes > 0 && backupRuntimeModules.some((rule) => rule.test(module.id.replace(/\\/g, '/'))))) {
        console.error(`Backup code reached ${chunk.file}`)
        failed = true
    }
    // One packaged Markdown lexer serves the Quick UI and the Side Panel.
    if (chunk.file !== 'markdown-lexer.js' && chunk.modules.some((module) => module.bytes > 0 && markdownLexerModules.some((rule) => rule.test(module.id.replace(/\\/g, '/'))))) {
        console.error(`A second Markdown lexer reached ${chunk.file}; load markdown-lexer.js instead`)
        failed = true
    }
}
// The model catalog is a private data file: no script contains it, and web pages cannot read it.
const catalogFile = 'model-catalog.json'
const catalogSource = readFileSync(join(process.cwd(), 'packages/model-capabilities/src/generated/catalog.json'))
const catalogPath = join(outDir, catalogFile)
if (!existsSync(catalogPath) || !readFileSync(catalogPath).equals(catalogSource)) {
    console.error(`${catalogFile} is missing or is not the generated catalog. Rebuild.`)
    failed = true
}
const catalogMaxKb = 256
if (catalogSource.length > catalogMaxKb * 1024) {
    console.error(`${catalogFile} is ${(catalogSource.length / 1024).toFixed(1)} KiB; the limit is ${catalogMaxKb} KiB`)
    failed = true
}
for (const chunk of graph.values()) {
    if (chunk.modules.some((module) => /model-capabilities\/src\/generated\//.test(module.id.replace(/\\/g, '/')))) {
        console.error(`The model catalog was compiled into ${chunk.file}; read ${catalogFile} instead`)
        failed = true
    }
}
// The package carries the license text of everything in it.
for (const [file, expected] of [[LICENSE_FILE, ownLicense()], [NOTICES_FILE, thirdPartyNotices(bundledModules(outDir))]]) {
    const path = join(outDir, /** @type {string} */ (file))
    if (!existsSync(path) || readFileSync(path, 'utf8') !== expected) {
        console.error(`${file} is missing or does not match what was bundled. Rebuild.`)
        failed = true
    }
}
// Low headroom is advisory. Only exceeding a cap fails the size check.
/** @param {string} entry @param {number} remaining @param {number} threshold */
function warnIfLow(entry, remaining, threshold) {
    if (remaining >= 0 && remaining < threshold) {
        console.warn(`Bundle budget: ${entry} has ${remaining} bytes remaining`)
    }
}

const criticalEntries = new Set(['background.js', 'content-scripts/content.js', 'quick-ui.js', panelEntry, 'math-renderer.js', 'code-renderer.js'])
const rows = []
for (const budget of budgets) {
    const path = join(outDir, budget.file)
    if (!existsSync(path)) {
        console.error(`Missing expected output ${budget.file}`)
        failed = true
        continue
    }
    const dependencies = initialFiles(budget.file)
    const sources = dependencies.map((file) => readFileSync(join(outDir, file)))
    const source = Buffer.concat(sources)
    const raw = sources.reduce((sum, item) => sum + item.length, 0)
    const gzip = sources.reduce((sum, item) => sum + gzipSync(item, { level: 9 }).length, 0)
    const gzipKb = gzip / 1024
    const overBudget = gzipKb > budget.maxGzipKb
    if (criticalEntries.has(budget.file)) warnIfLow(budget.name, budget.maxGzipKb * 1024 - gzip, 1024)
    const markers = (budget.forbiddenMarkers ?? []).filter((marker) => marker.test(source.toString('utf8')))
    const forbiddenModules = dependencies.flatMap((file) => graph.get(file)?.modules ?? [])
        .filter((module) => module.bytes > 0 && budget.forbiddenModules?.some((rule) => rule.test(module.id.replace(/\\/g, '/'))))
    if (overBudget || markers.length > 0 || forbiddenModules.length > 0) {
        failed = true
        if (forbiddenModules.length > 0) console.error(`${budget.name}: forbidden modules`, forbiddenModules.map((module) => module.id))
        const largest = dependencies.flatMap((file) => graph.get(file)?.modules ?? []).sort((a, b) => b.bytes - a.bytes).slice(0, 10)
        console.error(`${budget.name}: largest contributing modules`, largest)
    }
    rows.push({
        entry: budget.name,
        file: budget.file,
        rawKb: (raw / 1024).toFixed(1),
        gzipKb: gzipKb.toFixed(1),
        budgetKb: budget.maxGzipKb,
        status: overBudget ? 'OVER BUDGET' : markers.length > 0 ? `FORBIDDEN: ${markers.map(String).join(' ')}` : forbiddenModules.length > 0 ? 'FORBIDDEN MODULE' : 'ok',
    })
}

// Exactly one bundled engine and the two pinned language files (unpacked from .gz for Edge Add-ons) are optional resources.
const engine = 'ocr/tesseract-core-lstm.wasm.js'
const assets = new Map([
    [engine, { dependency: 'tesseract.js-core/tesseract-core-lstm.wasm.js', gunzip: false }],
    ...['eng', 'chi_sim'].map(lang => /** @type {[string, { dependency: string, gunzip: boolean }]} */ ([
        'ocr/' + lang + '.traineddata',
        { dependency: '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz', gunzip: true },
    ])),
])
let resources = 0
for (const [file, { dependency, gunzip }] of assets) {
    const content = readFileSync(join(outDir, file))
    const source = readFileSync(join(outDir, '../../node_modules', dependency))
    if (!content.equals(gunzip ? gunzipSync(source) : source)) throw Error('Unexpected OCR content: ' + file)
    resources += content.length
}
const files = walk(outDir).map(path => relative(outDir, path).replace(/\\/g, '/'))
for (const file of files) {
    if (/\.(?:gz|zip|tar|tgz|rar|7z|bz2|xz)$/i.test(file)) throw Error('Nested compressed asset is rejected by Edge store: ' + file)
    if (!assets.has(file) && (/tesseract|\.traineddata|\.wasm/i.test(file)
        || file.startsWith('ocr/'))) throw Error('Unexpected OCR asset: ' + file)
}
if (resources > 12 * 1024 ** 2 || !graph.has('ocr-worker.js') || !graph.has('chunks/ImageReader.js')) throw Error('Check OCR resources, reader or worker')
const privateFiles = ['ocr-worker.js', ...assets.keys()]
const visited = new Set()
/** @param {string} file */
function excludeOcr(file) {
    if (visited.has(file)) return
    visited.add(file)
    const chunk = graph.get(file)
    if (!chunk) throw Error('Missing chunk ' + file)
    if (privateFiles.includes(file) || chunk.modules.some(m => /features\/ocr\/|tesseract/.test(m.id.replace(/\\/g, '/')))) throw Error('OCR reached ' + file)
    for (const dependency of [...chunk.imports, ...chunk.dynamicImports]) excludeOcr(dependency)
}
for (const chunk of graph.values()) {
    if (chunk.isEntry && chunk.file !== panelEntry && chunk.file !== regionEntry && chunk.file !== 'ocr-worker.js') excludeOcr(chunk.file)
    if (initialFiles(panelEntry).includes(chunk.file) && chunk.modules.some(m => /features\/ocr\//.test(m.id.replace(/\\/g, '/')))) throw Error('Eager OCR load')
    if (chunk.modules.some(m => /node_modules\/.*tesseract/.test(m.id.replace(/\\/g, '/')))) throw Error('Bundled duplicate engine')
    if (chunk.modules.some(m => /features\/ocr\//.test(m.id.replace(/\\/g, '/')))) privateFiles.push(chunk.file)
}
for (const group of manifest.web_accessible_resources ?? []) {
    for (const pattern of group.resources) {
        const matcher = new RegExp('^' + pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
        if (privateFiles.some(file => matcher.test(file))) throw Error('Web accessible OCR')
    }
}
const completeJs = walk(outDir)
    .filter((f) => f.endsWith('.js'))
    .reduce((sum, f) => sum + statSync(f).size, 0)
const totalJs = completeJs - statSync(join(outDir, engine)).size
console.log({ completeJs, totalJs, resources, modelCatalog: catalogSource.length })
const totalJsRawLimit = 2.2 * 1024 ** 2
warnIfLow('Total JS (raw)', totalJsRawLimit - totalJs, 32 * 1024)
rows.push({ entry: 'Total JS (raw)', file: '*', rawKb: (totalJs / 1024).toFixed(1), gzipKb: '-', budgetKb: totalJsRawLimit / 1024, status: totalJs > totalJsRawLimit ? 'OVER BUDGET' : 'ok' })
if (totalJs > totalJsRawLimit) {
    failed = true
}

console.table(rows)

// Informational: how much of the worker each protocol adapter costs. MV3 workers cannot
// import() lazily, so the size of each protocol is reported, not limited.
const workerModules = initialFiles('background.js').flatMap((file) => graph.get(file)?.modules ?? [])
const protocolDirs = ['provider-clients/src/openai-chat', 'provider-clients/src/openai-responses', 'provider-clients/src/anthropic-messages', 'provider-clients/src/gemini', 'provider-clients/src/shared', 'model-capabilities/src']
console.table(protocolDirs.map((dir) => ({
    module: dir,
    rawKb: (workerModules.filter((m) => m.id.replace(/\\/g, '/').includes(dir)).reduce((sum, m) => sum + m.bytes, 0) / 1024).toFixed(1),
})))

// Secret leak scan across every build asset.
const secretMarkers = [/sk-[A-Za-z0-9]{20,}/]
// E2E test seams must never reach a production build. They can sit in chunks outside the budgeted
// entries (e2eCatalogUrl lives in the Options chunk), so every .js file is scanned.
const e2eSeamMarkers = [/__limidE2E/, /e2eCatalogUrl/, /backupReplies/, /vocabularyReplies/]
for (const file of walk(outDir)) {
    const text = readFileSync(file).toString('utf8')
    for (const marker of secretMarkers) {
        if (marker.test(text)) {
            console.error(`Possible secret in ${relative(outDir, file)}`)
            failed = true
        }
    }
    if (!file.endsWith('.js')) continue
    if (relative(outDir, file).replace(/\\/g, '/') !== 'background.js' && vocabularyGenerationPromptMarkers.some(marker => marker.test(text))) {
        console.error(`Worker-only writing prompt reached ${relative(outDir, file)}`)
        failed = true
    }
    for (const marker of e2eSeamMarkers) {
        if (marker.test(text)) {
            console.error(`E2E seam ${marker} in ${relative(outDir, file)}`)
            failed = true
        }
    }
}

if (failed) {
    console.error('Bundle budget check failed.')
    process.exit(1)
}
console.log('Bundle budgets OK.')
