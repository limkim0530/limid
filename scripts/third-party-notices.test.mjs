import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { formatNotices, moduleOrigins, thirdPartyNotices } from './third-party-notices.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const installed = (name) => join(root, 'apps/extension/node_modules', name, 'index.js')

test('tells packages, build tools, own code and unknown code apart', () => {
    assert.deepEqual(moduleOrigins([
        'D:\\work\\limid\\node_modules\\.pnpm\\react@19.2.8\\node_modules\\react\\index.js?commonjs-module',
        '\0D:/work/limid/node_modules/.pnpm/react@19.2.8/node_modules/react/index.js?commonjs-proxy',
        'D:/work/limid/node_modules/.pnpm/a@1/node_modules/@radix-ui/react-select/dist/index.mjs',
        'd:/work/limid/apps/extension/entrypoints/background.ts',
        'D:\\work\\limid\\packages\\core\\src\\index.ts',
        '\0virtual:wxt-background-entrypoint?D:/work/limid/apps/extension/entrypoints/background.ts',
        '\0vite/preload-helper.js',
        '\0rolldown/runtime.js',
        'D:/work/elsewhere/apps/copied.ts',
        '\0some-plugin:helper',
    ], 'D:\\work\\limid\\'), {
        directories: ['D:/work/limid/node_modules/.pnpm/a@1/node_modules/@radix-ui/react-select', 'D:/work/limid/node_modules/.pnpm/react@19.2.8/node_modules/react'],
        tools: ['rolldown', 'vite', 'wxt'],
        unknown: ['D:/work/elsewhere/apps/copied.ts', '\0some-plugin:helper'],
    })
})

test('lists packages with the same text once', () => {
    const text = formatNotices([
        { names: ['a 1.0.0'], license: 'MIT', text: 'Text A' },
        { names: ['b 1.0.0'], license: 'MIT', text: 'Text B' },
        { names: ['c 1.0.0'], license: 'MIT', text: 'Text A' },
        { names: ['d 1.0.0'], license: 'ISC', text: 'Text A' },
    ])
    assert.match(text, /\na 1\.0\.0\nc 1\.0\.0\n\nLicense: MIT\n-+\nText A\n/)
    assert.equal(text.match(/Text A/g)?.length, 2)
    assert.equal(text.match(/Text B/g)?.length, 1)
})

test('contains the texts of bundled, generated and copied code, the same on every run', () => {
    const modules = [installed('react'), installed('wxt'), '\0vite/preload-helper.js', '\0rolldown/runtime.js']
    const text = thirdPartyNotices(modules)
    for (const part of [/^react \d/m, /^wxt \d/m, /^vite \d/m, /^rolldown \d/m, /Meta Platforms/, /VoidZero Inc\. and Vite contributors/, /Apache License/, /Leptonica\./, /Independent JPEG Group/, /^Lucide /m, /^models\.dev /m]) assert.match(text, part)
    assert.doesNotMatch(text, /Licenses of bundled dependencies|\r/)
    assert.equal(thirdPartyNotices(modules.toReversed()), text)
})

test('refuses code of unknown origin and packages without a license text', () => {
    assert.throws(() => thirdPartyNotices(['\0some-plugin:helper']), /unknown origin.*\n.*some-plugin:helper/)
    // A workspace package has no license file of its own, like some packages from npm.
    assert.throws(() => thirdPartyNotices([installed('@limid/core')]), /@limid\/core .*has no license file/)
})
