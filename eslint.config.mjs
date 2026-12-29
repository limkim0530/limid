// @ts-check
import eslint from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

/**
 * Dependency-direction rules live here as `no-restricted-imports` blocks per
 * runtime boundary, and again in scripts/check-boundaries.mjs (which scans the
 * source tree without needing the ESLint toolchain). Both must agree.
 */

const markedForbidden = { group: ['marked', 'marked/*'], message: 'The Markdown engine may only be imported from apps/extension/src/features/markdown.' }
const optionalRendererForbidden = { group: ['katex', 'katex/*', 'lowlight', 'lowlight/*', 'highlight.js', 'highlight.js/*'], message: 'Rendering engines belong to features/markdown/renderers.' }
const contextualUiForbidden = { group: ['**/contextual-lookup/mount-contextual-lookup-ui', '**/contextual-lookup/mount-page-context-preview', '**/contextual-lookup/auto-lookup-controller', '**/contextual-lookup/bind-lookup-gestures', '**/contextual-lookup/display-selection', '**/contextual-lookup/quick-display-lookup', '**/contextual-lookup/contextual-lookup-messages', '**/contextual-lookup/lookup-button-icon'], message: 'Contextual controls, display adapters and timers belong to the optional UI script.' }

// Only the tree-shakable `zod/mini` API is allowed: classic `zod` carries every schema method and the JSON Schema generator into the worker.
const zodClassicForbidden = { regex: '^zod(?!/mini$|/locales$)(/|$)', message: 'Import zod through "zod/mini" (messages through "zod/locales"); classic zod is not tree-shakable.' }

const anyForbidden = { selector: "TSTypeReference > Identifier[name='any']", message: 'Use unknown and narrow instead of any.' }

const radixForbidden = { group: ['@radix-ui/*'], message: 'Import Radix only through the page-only PageSelect adapter.' }
const pageControlsForbidden = { group: ['@radix-ui/*', '**/ui/page-controls/**'], message: 'Page controls belong only to Options and Side Panel.' }

const coreForbidden = [
    optionalRendererForbidden,
    markedForbidden,
    zodClassicForbidden,
    { group: ['react', 'react-dom', 'react/*', 'react-dom/*'], message: 'Core must not depend on React.' },
    { group: ['wxt', 'wxt/*', '@wxt-dev/*'], message: 'Core must not depend on WXT.' },
    { group: ['dexie', 'dexie/*'], message: 'Core must not depend on Dexie.' },
    { group: ['@limid/provider-clients', '@limid/provider-clients/*'], message: 'Core must not depend on provider clients.' },
    { group: ['@limid/model-capabilities'], message: 'Core must not depend on model capabilities.' },
]

const contractsForbidden = [
    optionalRendererForbidden,
    markedForbidden,
    zodClassicForbidden,
    { group: ['react', 'react-dom', 'react/*', 'react-dom/*'], message: 'Contracts must not depend on React.' },
    { group: ['wxt', 'wxt/*', '@wxt-dev/*'], message: 'Contracts must not depend on WXT.' },
    { group: ['dexie', 'dexie/*'], message: 'Contracts must not depend on Dexie.' },
    { group: ['@limid/*'], message: 'Contracts is a leaf package.' },
]

const modelCapabilitiesForbidden = [
    optionalRendererForbidden,
    markedForbidden,
    zodClassicForbidden,
    { group: ['react', 'react-dom', 'react/*', 'react-dom/*', 'wxt', 'wxt/*', '@wxt-dev/*', 'dexie'], message: 'Model capabilities is data + pure functions only.' },
    { group: ['@limid/provider-clients', '@limid/provider-clients/*'], message: 'Model capabilities must not depend on provider clients.' },
]

const providerClientsForbidden = [
    optionalRendererForbidden,
    markedForbidden,
    zodClassicForbidden,
    { group: ['react', 'react-dom', 'react/*', 'react-dom/*', 'wxt', 'wxt/*', '@wxt-dev/*', 'dexie'], message: 'Provider clients must not depend on UI or Chrome storage.' },
]

const backgroundForbidden = [
    { group: ['**/features/workbench/**'], message: 'Workbench UI belongs to the Side Panel.' },
    optionalRendererForbidden,
    markedForbidden,
    zodClassicForbidden,
    { group: ['**/features/settings/**'], message: 'Settings adoption belongs to the Options and Side Panel UI.' },
    { group: ['react', 'react-dom', 'react/*', 'react-dom/*'], message: 'Service Worker must not depend on React.' },
    { group: ['katex', 'katex/*', 'tesseract.js'], message: 'Service Worker must not load KaTeX or OCR.' },
    { group: ['**/features/quick-translation/**', '**/features/selection/**', '**/features/history/**', '**/features/vocabulary/**', '**/features/speech/**', '**/features/markdown/**', '**/features/translation/**', '**/features/sites/**', '**/features/appearance/**', '**/features/data/**', '**/features/errors/**', '**/features/ocr/**', '**/features/region-capture/**'], message: 'Service Worker must not import UI features.' },
    { group: ['**/platform/web-speech/**'], message: 'Web Speech runs in pages, never in the Service Worker.' },
    { group: ['**/i18n/react', '**/i18n/messages/common', '**/i18n/messages/quick', '**/i18n/messages/sidepanel', '**/i18n/messages/options', '**/i18n/messages/kernel', '**/i18n/language-names', '**/i18n/describe-error', '**/i18n/format-time'], message: 'The Service Worker only carries the worker message catalog.' },
]

const kernelMarkdownForbidden = { group: ['**/features/markdown/**'], message: 'Content Kernel must not load the Markdown renderer.' }
const kernelErrorsForbidden = { group: ['**/features/errors/**'], message: 'Content Kernel carries no React error boundary.' }

const contentKernelForbidden = [
    { group: ['**/features/providers/**', '**/runtime/provider-models-client'], message: 'Model discovery belongs to Options.' },
    { group: ['**/features/workbench/**'], message: 'Workbench UI belongs to the Side Panel.' },
    optionalRendererForbidden,
    zodClassicForbidden,
    { group: ['**/features/settings/**'], message: 'Settings adoption belongs to the Options and Side Panel UI.' },
    { group: ['**/features/ocr/**', '**/features/region-capture/**'], message: 'Area recognition runs in its own extension page.' },
    { group: ['@limid/provider-clients', '@limid/provider-clients/*'], message: 'Content Kernel must not import provider clients.' },
    { group: ['@limid/model-capabilities'], message: 'Content Kernel must not import the capability catalog.' },
    { group: ['dexie', 'dexie/*'], message: 'Content Kernel must not import Dexie.' },
    { group: ['**/platform/chrome/storage/**'], message: 'Content Kernel must not read trusted storage.' },
    { group: ['**/platform/chrome/permissions/**'], message: 'Content Kernel cannot call chrome.permissions.' },
    { group: ['**/platform/chrome/runtime/history-client', '**/features/history/**'], message: 'History is only readable from extension pages.' },
    { group: ['@limid/core/sites', '**/features/sites/**'], message: 'Site rules and their matcher never enter a page bundle.' },
    { group: ['**/features/vocabulary-highlight/**', '!**/features/vocabulary-highlight/highlight-switch', '!**/features/vocabulary-highlight/vocabulary-highlight-api'], message: 'Marking saved words is a separate script; the kernel only switches it.' },
    { group: ['@limid/core/vocabulary-match'], message: 'Saved words are matched in the worker.' },
    { group: ['**/features/data/**'], message: 'Settings reset is an Options-only feature.' },
    { group: ['**/features/selection/options/**'], message: 'The Selection settings section is Options-only; the kernel shares the rest of features/selection.' },
    { group: ['**/i18n/messages/sidepanel', '**/i18n/messages/options', '**/i18n/messages/worker'], message: 'Page bundles only carry their own message catalogs.' },
]

const kernelI18nForbidden = { group: ['**/i18n/react', '**/i18n/messages/common', '**/i18n/messages/quick', '**/i18n/language-names', '**/i18n/describe-error', '**/i18n/format-time'], message: 'The Content Kernel only carries the kernel message catalog.' }

for (const rules of [coreForbidden, contractsForbidden, modelCapabilitiesForbidden, providerClientsForbidden, backgroundForbidden, contentKernelForbidden]) rules.push(pageControlsForbidden)

export default tseslint.config(
    {
        files: ['apps/extension/src/features/contextual-lookup/{mount-contextual-lookup-ui,display-selection,contextual-lookup-messages,auto-lookup-controller,bind-lookup-gestures}.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: [
            { group: ['react', 'react/*', 'react-dom', 'react-dom/*', 'zod', 'zod/*', 'marked', '@floating-ui/*', '@limid/*'], allowTypeImports: true, message: 'Optional contextual UI has no framework, schema or business adapters.' },
            { group: ['**/platform/**', '**/background/**', '**/quick-translation/**', '**/workbench/**', '**/speech/**', '**/i18n/**'], message: 'Only DOM, local copy and captured Root callbacks belong here.' },
        ] }], 'no-restricted-globals': ['error', 'chrome', 'fetch', 'localStorage', 'indexedDB'] },
    },
    {
        ignores: ['**/node_modules/**', '**/.output/**', '**/.wxt/**', '**/dist/**', '**/coverage/**', '**/test-results/**', 'assets/**', 'docs/**', '.agents/**', '.claude/**'],
    },
    eslint.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    ...tseslint.configs.stylisticTypeChecked,
    {
        languageOptions: {
            parserOptions: {
                project: [
                    './packages/*/tsconfig.test.json',
                    './apps/extension/tsconfig.json',
                    './apps/extension/tsconfig.background.json',
                    './apps/extension/e2e/tsconfig.json',
                ],
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
            '@typescript-eslint/no-unnecessary-condition': 'off',
            '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
            '@typescript-eslint/no-non-null-assertion': 'error',
            '@typescript-eslint/no-explicit-any': 'error',
            'no-restricted-syntax': ['error', anyForbidden],
        },
    },
    {
        files: ['scripts/**/*.mjs', '*.mjs', '*.ts'],
        ...tseslint.configs.disableTypeChecked,
        languageOptions: {
            ...tseslint.configs.disableTypeChecked.languageOptions,
            globals: { ...globals.node },
        },
    },
    {
        files: ['**/*.test.ts', '**/*.test.tsx', '**/test-utils/**/*.ts', 'apps/extension/e2e/**/*.ts'],
        rules: {
            '@typescript-eslint/require-await': 'off',
            '@typescript-eslint/no-non-null-assertion': 'off',
        },
    },
    {
        files: ['packages/core/src/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: coreForbidden }] },
    },
    {
        files: ['packages/contracts/src/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: contractsForbidden }] },
    },
    {
        files: ['packages/model-capabilities/src/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: modelCapabilitiesForbidden }] },
    },
    {
        files: ['packages/provider-clients/src/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: providerClientsForbidden }] },
    },
    {
        files: ['apps/extension/entrypoints/background.ts', 'apps/extension/entrypoints/translation-runtime.ts', 'apps/extension/entrypoints/sync-runtime.ts', 'apps/extension/entrypoints/backup-runtime.ts', 'apps/extension/src/background/**/*.ts', 'apps/extension/src/platform/chrome/**/*.ts', 'apps/extension/src/platform/webdav/**/*.ts'],
        languageOptions: { globals: { ...globals.serviceworker, chrome: 'readonly' } },
        rules: { 'no-restricted-imports': ['error', { patterns: [...backgroundForbidden, { group: ['**/features/contextual-lookup/**'], message: 'Contextual UI is page-only.' }] }] },
    },
    {
        files: ['apps/extension/entrypoints/content.ts', 'apps/extension/src/features/selection/**/*.ts', 'apps/extension/src/platform/chrome/runtime/**/*.ts'],
        ignores: ['apps/extension/src/features/selection/options/**'],
        languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
        rules: { 'no-restricted-imports': ['error', { patterns: [...contentKernelForbidden, markedForbidden, kernelMarkdownForbidden, kernelErrorsForbidden, kernelI18nForbidden, { group: ['**/features/contextual-lookup/**'], message: 'Contextual UI is optional page UI.' }] }] },
    },
    {
        files: ['apps/extension/src/features/quick-translation/**/*.{ts,tsx}'],
        languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
        rules: { 'no-restricted-imports': ['error', { patterns: [...contentKernelForbidden, markedForbidden, contextualUiForbidden, { group: ['**/i18n/messages/kernel'], message: 'The kernel catalog belongs to the Content Kernel alone.' }] }] },
    },
    {
        files: ['apps/extension/src/features/word-hover/{mount-word-hover-ui,word-hit-target,word-hover-state,word-hover-messages}.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [
                { group: ['react', 'react/*', 'react-dom', 'react-dom/*', 'wxt', 'wxt/*', '@wxt-dev/*', 'zod', 'zod/*', 'marked', 'marked/*', '@floating-ui/*'], allowTypeImports: true, message: 'The optional word popup carries no framework, Schema or rendering engine.' },
                { group: ['@limid/contracts', '@limid/contracts/*', '@limid/provider-clients', '@limid/provider-clients/*', '@limid/model-capabilities', '@limid/model-capabilities/*'], allowTypeImports: true, message: 'The word popup receives only task projections and narrow callbacks.' },
                { group: ['**/platform/chrome/storage/**', '**/platform/chrome/permissions/**', '**/platform/web-speech/**', '**/src/background/**', '**/features/{selection,history,data,vocabulary,speech}/**', '**/dictionary/build-*'], allowTypeImports: true, message: 'Provider, persistence, selection capabilities and speech implementations stay outside the word popup.' },
            ] }],
        },
    },
    {
        // The page script that marks saved words asks the worker for positions and has no other source.
        files: ['apps/extension/src/features/vocabulary-highlight/**/*.ts'],
        ignores: ['**/*.test.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ regex: '^(?!\\./)', allowTypeImports: true, message: 'Only its own modules; everything else is a type or a passed-in function.' }] }],
            'no-restricted-globals': ['error', 'chrome', 'fetch', 'localStorage', 'indexedDB'],
        },
    },
    {
        // Everything else in the extension app (pages, non-markdown features): marked only through features/markdown.
        files: ['apps/extension/entrypoints/sidepanel/**/*.{ts,tsx}', 'apps/extension/entrypoints/options/**/*.{ts,tsx}', 'apps/extension/entrypoints/region-capture/**/*.{ts,tsx}', 'apps/extension/entrypoints/quick-ui.ts', 'apps/extension/src/features/{region-capture,translation,history,vocabulary,speech,actions,providers,workbench,settings,sites,appearance,data,catalog,errors}/**/*.{ts,tsx}', 'apps/extension/src/features/selection/options/**/*.{ts,tsx}', 'apps/extension/src/platform/web-speech/**/*.{ts,tsx}', 'apps/extension/src/i18n/**/*.{ts,tsx}'],
        ignores: ['apps/extension/src/i18n/catalogs.test.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: [radixForbidden, markedForbidden, zodClassicForbidden, optionalRendererForbidden, contextualUiForbidden, { group: ['@limid/provider-clients/models'], message: 'The model list network adapter is Worker-only.' }] }] },
    },
    {
        // Shared SVG/control leaves remain safe for Quick; page controls have their own boundary.
        files: ['apps/extension/src/ui/**/*.{ts,tsx}'],
        ignores: ['apps/extension/src/ui/page-controls/**', '**/*.test.{ts,tsx}'],
        rules: { 'no-restricted-imports': ['error', { patterns: [pageControlsForbidden, markedForbidden, optionalRendererForbidden, zodClassicForbidden] }] },
    },
    {
        files: ['apps/extension/entrypoints/quick-ui.ts', 'apps/extension/src/features/quick-translation/**/*.{ts,tsx}'],
        ignores: ['**/*.test.{ts,tsx}'],
        rules: { 'no-restricted-imports': ['error', { patterns: [...contentKernelForbidden, markedForbidden, contextualUiForbidden] }] },
    },
    {
        files: ['apps/extension/**/*.{ts,tsx}'],
        languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
    },
    {
        // Controls and icons come from src/ui, so every surface looks the same.
        files: ['apps/extension/src/**/*.tsx', 'apps/extension/entrypoints/**/*.tsx'],
        ignores: ['apps/extension/src/ui/**', '**/*.test.tsx'],
        rules: { 'no-restricted-syntax': ['error', anyForbidden,
            { selector: "JSXOpeningElement[name.name='select']", message: 'Use PageSelect or SegmentedControl from src/ui.' },
            { selector: "JSXOpeningElement[name.name='svg']", message: 'Add the icon to src/ui/icons.tsx.' },
            { selector: "JSXOpeningElement[name.name='input']:has(JSXAttribute[name.name='type'][value.value='range'], JSXAttribute[name.name='type'] > JSXExpressionContainer > Literal[value='range'])", message: 'Use RangeSlider from src/ui/RangeSlider.tsx.' },
            { selector: "JSXOpeningElement[name.name=/^(Star|Speaker)Icon$/]", message: 'Use SaveButton or SpeakButton from src/ui/buttons.tsx.' },
        ] },
    },
    {
        // Shared visual helpers must also remain safe to import into the Kernel.
        files: ['apps/extension/src/features/appearance/{appearance-values,accent-colors,apply-appearance}.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [
                ...contentKernelForbidden, markedForbidden, kernelMarkdownForbidden, kernelErrorsForbidden,
                { group: ['react', 'react-dom', 'react/*', 'react-dom/*', 'wxt', 'wxt/*', '@wxt-dev/*', 'zod', 'zod/*'], message: 'Appearance helpers carry no runtime framework or Schema.' },
                { group: ['@limid/contracts', '@limid/contracts/*'], allowTypeImports: true, message: 'Appearance helpers may only import Contracts types.' },
                { group: ['**/platform/**', '**/i18n/**', '**/AppearanceSettingsSection'], message: 'Appearance helpers have no transport, locale catalog or settings UI.' },
            ] }],
            'no-restricted-globals': ['error', 'chrome', 'fetch', 'window', 'document', 'localStorage', 'indexedDB'],
        },
    },
    {
        files: ['apps/extension/src/features/translation/output-rendering.ts', 'apps/extension/src/features/quick-translation/quick-contextual-lookup.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [
                { group: ['*'], allowTypeImports: true, message: 'This helper is a pure function with type-only imports.' },
            ] }],
            'no-restricted-globals': ['error', 'chrome', 'fetch', 'window', 'document', 'localStorage', 'indexedDB'],
        },
    },
    {
        files: ['apps/extension/src/features/providers/append-discovered-models.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ group: ['*'], allowTypeImports: true, message: 'Appending model IDs is a pure calculation with type-only imports.' }] }],
            'no-restricted-globals': ['error', 'chrome', 'fetch', 'window', 'document', 'localStorage', 'indexedDB'],
        },
    },
    {
        files: ['apps/extension/src/features/markdown/**/*.{ts,tsx}', 'apps/extension/entrypoints/{math,code}-renderer.ts', 'apps/extension/entrypoints/markdown-lexer.ts'],
        ignores: ['**/*.test.{ts,tsx}', 'apps/extension/src/features/markdown/renderers/**'],
        rules: { 'no-restricted-imports': ['error', { patterns: [pageControlsForbidden, zodClassicForbidden, optionalRendererForbidden] }] },
    },
    {
        files: ['apps/extension/src/features/quick-translation/**/*.test.{ts,tsx}'],
        rules: { 'no-restricted-imports': ['error', { patterns: [...contentKernelForbidden, markedForbidden, { group: ['**/i18n/messages/kernel'], message: 'The kernel catalog belongs to the Content Kernel alone.' }] }] },
    },
    {
        files: ['apps/extension/src/features/workbench/**/*.test.{ts,tsx}'],
        rules: { 'no-restricted-imports': ['error', { patterns: [markedForbidden, zodClassicForbidden, optionalRendererForbidden, { group: ['@limid/provider-clients/models'], message: 'The model list network adapter is Worker-only.' }] }] },
    },
)
