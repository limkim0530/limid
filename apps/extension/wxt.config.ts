import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { defineConfig } from 'wxt'
import { writeLicenses } from '../../scripts/third-party-notices.mjs'

const resolveAsset = createRequire(import.meta.url).resolve

export default defineConfig({
    srcDir: '.',
    modules: ['@wxt-dev/module-react'],
    imports: false,
    hooks: {
        'build:publicAssets'(wxt, files) {
            const ocrDir = join(wxt.config.wxtDir, 'ocr')
            mkdirSync(ocrDir, { recursive: true })
            for (const [relativeDest, path] of Object.entries({
                'ocr/tesseract-core-lstm.wasm.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
                // Data of its own, read when needed, so that it never weighs on a script.
                'model-catalog.json': '@limid/model-capabilities/catalog.json',
            })) files.push({ relativeDest, absoluteSrc: resolveAsset(path) })
            // Microsoft Edge Add-ons rejects nested compressed files (.gz) inside the extension zip.
            for (const [lang, pkg] of [
                ['eng', '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'],
                ['chi_sim', '@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz'],
            ] as const) {
                const dest = join(ocrDir, `${lang}.traineddata`)
                writeFileSync(dest, gunzipSync(readFileSync(resolveAsset(pkg))))
                files.push({ relativeDest: `ocr/${lang}.traineddata`, absoluteSrc: dest })
            }
        },
        'build:done'(wxt, output) {
            if (wxt.config.command !== 'build') return
            for (const fileName of writeLicenses(wxt.config.outDir)) output.publicAssets.push({ type: 'asset', fileName })
        },
    },
    zip: { name: 'limid', exclude: ['build-meta/**'] },
    vite: () => ({
        plugins: [{
            name: 'ocr-reader-retry',
            outputOptions(options) {
                const normal = options.chunkFileNames ?? 'chunks/[name]-[hash].js'
                return { ...options, chunkFileNames: chunk => chunk.name === 'ImageReader' ? 'chunks/ImageReader.js'
                    : typeof normal === 'function' ? normal(chunk) : normal }
            },
        }, {
            name: 'runtime-bundle-report',
            generateBundle(_options, bundle) {
                const chunks = Object.values(bundle).filter((output) => output.type === 'chunk')
                const name = chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.name).sort().join('-').replace(/[^a-zA-Z0-9_-]/g, '-') || 'shared'
                this.emitFile({
                    type: 'asset',
                    fileName: `build-meta/${name}.json`,
                    source: JSON.stringify(chunks.map((chunk) => ({
                        file: chunk.fileName, imports: chunk.imports, dynamicImports: chunk.dynamicImports,
                        isEntry: chunk.isEntry, facade: chunk.facadeModuleId,
                        modules: Object.entries(chunk.modules).map(([id, module]) => ({ id, bytes: module.renderedLength })),
                    }))),
                })
            },
        }],
        build: {
            modulePreload: false,
        }
    }),
    manifest: () => ({
        // Manifest copy lives in public/_locales/{en,zh_CN}/messages.json; Chrome picks the browser language.
        name: '__MSG_extensionName__',
        short_name: 'Limid',
        description: '__MSG_extensionDescription__',
        default_locale: 'en',
        minimum_chrome_version: '116',
        content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
        // `version` is intentionally omitted: WXT reads it from apps/extension/package.json, the single source.
        // Resident site access: Provider requests and area capture need no runtime prompt. `scripting` only
        // mounts the area overlay into the target tab's top frame. `alarms` times the automatic sync.
        permissions: ['storage', 'sidePanel', 'contextMenus', 'webNavigation', 'scripting', 'alarms'],
        host_permissions: ['<all_urls>'],
        action: { default_title: '__MSG_actionTitle__' },
        // Reserved command: Chrome applies the native side-panel action toggle.
        commands: {
            _execute_action: {
                suggested_key: { default: 'Alt+Shift+S' },
                description: '__MSG_commandOpenPanel__',
            },
            // Opens the Quick UI card on the page's current selection.
            'translate-selection': {
                suggested_key: { default: 'Alt+Shift+T' },
                description: '__MSG_commandTranslateSelection__',
            },
            // Freezes the visible tab for area recognition.
            'capture-region': {
                suggested_key: { default: 'Alt+Shift+O' },
                description: '__MSG_commandCaptureRegion__',
            },
        },
        web_accessible_resources: [
            {
                resources: ['quick-ui.js', 'math-renderer.js', 'code-renderer.js', 'word-hover-ui.js', 'contextual-lookup-ui.js', 'markdown-lexer.js', 'card-sizing-ui.js', 'vocabulary-highlight.js'],
                matches: ['<all_urls>'],
            },
            // The area overlay page only; its scripts and the OCR engine stay private.
            {
                resources: ['region-capture.html'],
                matches: ['<all_urls>'],
            },
        ],
    }),
})
