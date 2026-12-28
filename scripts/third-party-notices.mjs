// @ts-check
/**
 * Writes LICENSE.txt and THIRD-PARTY-NOTICES.txt into the built extension.
 *
 * The notices come from the modules that were actually bundled, so they follow every change of the dependencies.
 * Code of unknown origin and packages without a license text stop the build: MIT, BSD and Apache all ask for the
 * text to travel with the package. Texts that upstream does not ship are kept in apps/extension/third-party/.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** @typedef {{ names: string[], license: string, text: string }} Notice */

const root = fileURLToPath(new URL('..', import.meta.url))
const extension = join(root, 'apps/extension')
const kept = join(extension, 'third-party')

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt'
export const LICENSE_FILE = 'LICENSE.txt'

/** Packages published without their license file. @type {Record<string, string>} */
const keptTexts = {
    '@webext-core/isolated-element': 'webext-core.txt',
    '@wxt-dev/browser': 'wxt.txt',
    'react-remove-scroll-bar': 'react-remove-scroll-bar.txt',
    'wxt': 'wxt.txt',
}

/** Code the build tools write into the output, by module ID. @type {[RegExp, string][]} */
const helpers = [
    [/^virtual:wxt-/, 'wxt'],
    [/^vite\//, 'vite'],
    [/^rolldown\//, 'rolldown'],
]

/** The version whose build recipe was read for `engineParts`; its submodules pin the libraries. */
const ENGINE_VERSION = '7.0.0'
/**
 * Compiled into the recognition engine besides Tesseract itself. LLVM's libc++ is left out on purpose: its license
 * exception waives the notice for compiled code.
 * @type {[string, string, string][]}
 */
const engineParts = [
    ['Leptonica', 'BSD-2-Clause', 'leptonica.txt'],
    ['libpng', 'libpng-2.0', 'libpng.txt'],
    ['libjpeg', 'IJG', 'libjpeg.txt'],
    ['LibTIFF', 'libtiff', 'libtiff.txt'],
    ['GIFLIB', 'MIT', 'giflib.txt'],
    ['libwebp', 'BSD-3-Clause', 'libwebp.txt'],
    ['OpenLibm (its test files are not included)', 'MIT, BSD-2-Clause and ISC', 'openlibm.txt'],
    ['zlib', 'Zlib', 'zlib.txt'],
    ['Emscripten', 'MIT', 'emscripten.txt'],
    ['musl', 'MIT', 'musl.txt'],
]

/** @param {string} path */
const slashed = (path) => path.replaceAll('\\', '/')
/** Same text on every system. @param {string} text */
const clean = (text) => text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim()
/** @param {string} path */
const read = (path) => clean(readFileSync(path, 'utf8'))

/** The directory of an installed package, as seen from another one. @param {string} name @param {string} [from] */
function installed(name, from = extension) {
    const directory = createRequire(join(from, 'package.json')).resolve.paths(name)?.map((folder) => join(folder, name)).find((path) => existsSync(join(path, 'package.json')))
    if (!directory) throw Error(`${name} is not installed. Run "pnpm install".`)
    return realpathSync(directory)
}
/** @param {string} directory @returns {{ name: string, version: string, license: string }} */
const manifest = (directory) => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))

/**
 * Where every bundled module comes from. Paths may contain several `node_modules`; the last one names the package.
 * @param {string[]} ids Module IDs of the bundler
 * @param {string} [workspace] The repository, whose own code needs no notice
 */
export function moduleOrigins(ids, workspace = root) {
    /** @type {Set<string>} */
    const directories = new Set()
    /** @type {Set<string>} */
    const tools = new Set()
    /** @type {string[]} */
    const unknown = []
    const own = slashed(workspace).replace(/\/$/, '').toLowerCase()
    for (const id of ids) {
        const path = slashed(id).replace(/^\0/, '')
        const directory = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0]
        const tool = helpers.find(([pattern]) => pattern.test(path))?.[1]
        if (tool) tools.add(tool)
        else if (directory) directories.add(directory)
        else if (!['apps', 'packages'].some((folder) => path.toLowerCase().startsWith(`${own}/${folder}/`))) unknown.push(id)
    }
    return { directories: [...directories].sort(), tools: [...tools].sort(), unknown }
}

/**
 * The license text of an installed package, or undefined when neither the package nor `third-party/` has one.
 * @param {string} name @param {string} directory
 */
function licenseText(name, directory) {
    const shipped = readdirSync(directory).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort()
        .map((file) => read(join(directory, file)))
    // Vite's file goes on with the licenses of what the tool itself contains, none of which reaches our output.
    if (name === 'vite') return shipped[0]?.split('\n# Licenses of bundled dependencies')[0]?.trim()
    if (shipped.length > 0) return shipped.join('\n\n')
    const file = keptTexts[name]
    return file ? read(join(kept, file)) : undefined
}

/** @param {string} directory @returns {Notice} */
function packageNotice(directory) {
    const { name, version, license } = manifest(directory)
    const text = licenseText(name, directory)
    if (!text) throw Error(`${name} ${version} has no license file. Copy the text from its repository to ${slashed(kept)}/ and list it in keptTexts.`)
    return { names: [`${name} ${version}`], license, text }
}

/** Everything that is copied into the extension instead of being bundled. @returns {Notice[]} */
function copiedNotices() {
    /** @param {string} name @param {string} expected */
    const pinned = (name, expected) => {
        const { version } = manifest(installed(name))
        if (version !== expected) throw Error(`${name} is ${version}, but its notices were written for ${expected}. Check what it contains now, then update scripts/third-party-notices.mjs.`)
        return `${name} ${version}`
    }
    const engine = pinned('tesseract.js-core', ENGINE_VERSION)
    const data = ['eng', 'chi_sim'].map((language) => pinned(`@tesseract.js-data/${language}`, '1.0.0'))
    return [
        {
            names: [
                `${engine} (ocr/tesseract-core-lstm.wasm.js, unchanged), https://github.com/naptha/tesseract.js-core`,
                'Tesseract OCR, compiled into tesseract.js-core, https://github.com/tesseract-ocr/tesseract',
                `Tesseract language data 4.0.0_best_int (ocr/*.traineddata, unpacked from .traineddata.gz), https://github.com/tesseract-ocr/tessdata_best, from ${data.join(' and ')}`,
            ],
            license: 'Apache-2.0',
            text: read(join(installed('tesseract.js-core'), 'LICENSE')),
        },
        ...engineParts.map(([name, license, file]) => ({ names: [`${name}, compiled into tesseract.js-core`], license, text: read(join(kept, 'ocr', file)) })),
        { names: ['Lucide (shapes of icons), https://lucide.dev'], license: 'ISC', text: read(join(extension, 'src/ui/LUCIDE-LICENSE.txt')) },
        { names: ['models.dev (model-catalog.json, converted and merged), https://github.com/anomalyco/models.dev'], license: 'MIT', text: read(join(kept, 'models.dev.txt')) },
    ]
}

/** @param {Notice[]} notices */
export function formatNotices(notices) {
    /** @type {Map<string, Notice>} */
    const byText = new Map()
    for (const notice of notices) {
        const key = `${notice.license}\n${notice.text}`
        const same = byText.get(key)
        byText.set(key, same ? { ...same, names: [...same.names, ...notice.names] } : notice)
    }
    return `Third-party software in Limid

Limid itself is under the MIT License, see ${LICENSE_FILE}. It contains the software and data listed below, each under
its own license.
${[...byText.values()].map(({ names, license, text }) => `
${'='.repeat(80)}
${names.join('\n')}

License: ${license}
${'-'.repeat(80)}
${text}
`).join('')}`
}

/** @param {string[]} moduleIds Every module in the output, as the bundler names it */
export function thirdPartyNotices(moduleIds) {
    const { directories, tools, unknown } = moduleOrigins(moduleIds)
    if (unknown.length > 0) throw Error(`Bundled code of unknown origin; name its source in scripts/third-party-notices.mjs:\n${unknown.join('\n')}`)
    const wxt = installed('wxt')
    const vite = installed('vite', wxt)
    /** @type {Record<string, string>} */
    const toolDirectories = { wxt, vite, rolldown: installed('rolldown', vite) }
    /** @type {Map<string, Notice>} */
    const packages = new Map()
    for (const directory of [...directories, ...tools.map((tool) => /** @type {string} */ (toolDirectories[tool]))]) {
        const notice = packageNotice(directory)
        packages.set(/** @type {string} */ (notice.names[0]), notice)
    }
    const bundled = [...packages].sort(([left], [right]) => left < right ? -1 : 1).map(([, notice]) => notice)
    return formatNotices([...bundled, ...copiedNotices()])
}

/** Module IDs from the build report every bundle leaves in `build-meta/`. @param {string} outDir */
export function bundledModules(outDir) {
    const reports = join(outDir, 'build-meta')
    return readdirSync(reports).flatMap((file) => /** @type {{ modules: { id: string }[] }[]} */ (JSON.parse(readFileSync(join(reports, file), 'utf8'))))
        .flatMap((chunk) => chunk.modules.map((module) => module.id))
}

/** Our own license, as the package contains it. */
export const ownLicense = () => `${read(join(root, 'LICENSE'))}\n`

/** Adds both files to a finished build and returns their names. @param {string} outDir */
export function writeLicenses(outDir) {
    writeFileSync(join(outDir, LICENSE_FILE), ownLicense())
    writeFileSync(join(outDir, NOTICES_FILE), thirdPartyNotices(bundledModules(outDir)))
    return [LICENSE_FILE, NOTICES_FILE]
}
