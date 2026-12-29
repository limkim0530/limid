import type { HistoryItemV1, Settings, VocabularyItemV1 } from '@limid/contracts'
import { splitSpeechText } from '@limid/core/speech'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { INLINE_SENTENCES, inlineDictionaryOutput, resilientContextualOutput } from '../fixtures/inline-speech-output'
import { finishPageSpeech, pageSpeech, recordContentSpeech, recordPageSpeech, type RecordedSpeech } from '../fixtures/inline-speech'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { chooseQuickSource } from '../fixtures/navigation'
import { quickLookupButton, quickOriginal, selectQuickOriginal, QUICK_CONTEXT_SOURCE } from '../fixtures/quick-contextual-lookup'
import { openPageContextGroup, pageContextSend, pageContextText, pageContextView, selectPageContextWord } from '../fixtures/page-context-lookup'

const variants = [
    { locale: 'en', theme: 'light', fontSize: 'default', layout: 'standard', width: 920, scale: 1 },
    { locale: 'zh-CN', theme: 'dark', fontSize: 'large', layout: 'compact', width: 320, scale: 1.25 },
] as const
async function panel(context: BrowserContext, extensionId: string) {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeEnabled(); return page
}
async function rows(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}
async function fonts(result: Locator) {
    return result.evaluate(element => Object.fromEntries(['dictionary-result', 'dictionary-term', 'dictionary-phonetic', 'dictionary-definition', 'dictionary-examples'].map(name => {
        const node = element.querySelector('.' + name)
        return [name, node ? Number.parseFloat(getComputedStyle(node).fontSize) : null]
    })))
}
async function rawSpans(result: Locator, raw: string) {
    const spans = await result.locator('[data-result-start]').evaluateAll(nodes => nodes.map(node => ({ start: Number((node as HTMLElement).dataset.resultStart), end: Number((node as HTMLElement).dataset.resultEnd), text: node.textContent })))
    expect(spans.length).toBeGreaterThan(3)
    for (const span of spans) expect(raw.slice(span.start, span.end)).toBe(span.text)
}
async function copy(page: Page, scope: Page | Locator, raw: string) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']); await page.bringToFront()
    await scope.getByRole('button', { name: /^(Copy|复制)$/, exact: true }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === 'win32' ? raw.replaceAll('\n', '\r\n') : raw)
}
async function keyboardRange(page: Page, field: Locator, start: number, end: number) {
    await page.bringToFront(); await field.focus(); await page.keyboard.press('Control+Home')
    for (let index = 0; index < start; index++) await page.keyboard.press('ArrowRight')
    for (let index = start; index < end; index++) await page.keyboard.press('Shift+ArrowRight')
}

/** Advance the controlled browser callbacks only after each real utterance is observable. */
async function readEntireResult(button: Locator, recording: { calls(): Promise<RecordedSpeech[]>; finish(index: number): Promise<void> }) {
    const handle = await button.elementHandle()
    if (!handle) throw new Error('Missing result reading button')
    const start = (await recording.calls()).length
    try {
        await handle.click()
        await expect.poll(async () => (await recording.calls()).length).toBe(start + 1)
        for (let chunk = 0; chunk < 80; chunk++) {
            const length = (await recording.calls()).length
            await recording.finish(length - 1)
            await expect.poll(async () => await handle.getAttribute('aria-pressed') === 'false' || (await recording.calls()).length > length).toBe(true)
            if (await handle.getAttribute('aria-pressed') === 'false') return (await recording.calls()).slice(start)
        }
        throw new Error('Result reading did not finish')
    } finally { await handle.dispose() }
}

const contentTargets = [
    { locale: 'en', target: 'zh-Hans', name: 'Simplified Chinese', tag: 'zh-CN', voice: 'controlled-zh-CN', original: '原形：', context: '语境释义', sentence: '句意', idioms: '习语与搭配', examples: '例句' },
    { locale: 'zh-CN', target: 'en', name: '英语', tag: 'en-US', voice: 'controlled-en-US', original: 'Original form: ', context: 'Meaning in context', sentence: 'Sentence meaning', idioms: 'Idioms and collocations', examples: 'Examples' },
    { locale: 'en', target: 'zh-Hant', name: 'Traditional Chinese', tag: 'zh-TW', voice: 'controlled-zh-TW', original: '原形：', context: '語境釋義', sentence: '句意', idioms: '習語與搭配', examples: '例句' },
    { locale: 'zh-CN', target: 'ja', name: '日语', tag: 'ja-JP', voice: 'controlled-ja-JP', original: '原形：', context: '文脈での意味', sentence: '文の意味', idioms: '慣用句と連語', examples: '例文' },
    { locale: 'en', target: 'fr', name: 'French', tag: 'fr-FR', voice: 'controlled-fr-FR', original: 'Forme originale : ', context: 'Sens en contexte', sentence: 'Sens de la phrase', idioms: 'Expressions et collocations', examples: 'Exemples' },
] as const

for (const [index, target] of contentTargets.entries()) for (const surface of ['Quick', 'Panel'] as const) {
    test(`${surface} uses ${target.locale} UI with ${target.target} content/full reading and retained navigation`, async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker, server }, info) => {
        const narrow = index % 2 === 0, layout = narrow ? 'compact' : 'standard'
        await configureProvider({ apiKey: 'sk-inline', language: target.locale, theme: narrow ? 'dark' : 'light', fontSize: narrow ? 'large' : 'default', quickCard: { layout, startPinned: true } })
        await serviceWorker.evaluate(async target => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.translation = { ...settings.translation, sourceLanguage: 'en', targetLanguage: target.target }
            settings.speech = { rate: 1.25, voices: [{ language: target.target, voiceURI: target.voice }, { language: 'en', voiceURI: 'controlled-en-US' }].filter((voice, index, voices) => voices.findIndex(other => other.language === voice.language) === index) }
            settings.revision++; await chrome.storage.local.set({ settings })
        }, target)
        await recordPageSpeech(context)
        const page = surface === 'Panel' ? await panel(context, extensionId) : await openFixturePage('word')
        await page.setViewportSize({ width: narrow ? 320 : 1024, height: narrow ? 480 : 780 })
        const isolated = surface === 'Quick' ? await recordContentSpeech(context, page, extensionId) : undefined
        const recording = isolated ?? { calls: () => pageSpeech(page), finish: (index: number) => finishPageSpeech(page, index) }
        const scope = surface === 'Quick' ? card(page) : page
        const result = surface === 'Quick' ? card(page).locator('.ai-card__result') : page.locator('.translation-result')
        try {
            if (surface === 'Quick') { await selectElementText(page, '#word'); await trigger(page).click() }
            else { await page.locator('#workbench-input').fill('Serendipitty'); await page.locator('.run-bar > button.primary').click() }
            await expect(surface === 'Quick' ? card(page) : page.locator('main')).toHaveAttribute('data-status', 'completed')
            await expect(result.locator('.dictionary-original-form')).toHaveText(target.original + 'serendipity')
            await expect(result.locator('.dictionary-examples')).toHaveAttribute('aria-label', target.examples)
            await expect(result.locator('.dictionary-etymology + .dictionary-examples > h3:first-child')).toHaveText(target.examples)
            await expect(result.locator('.dictionary-pos')).toHaveText(['noun'])
            const wordRaw = inlineDictionaryOutput('serendipity', false, target.target !== 'en'); await rawSpans(result, wordRaw)
            const wordCalls = await readEntireResult(scope.getByRole('button', { name: /^(Listen|朗读)$/, exact: true }), recording)
            expect(wordCalls.map(call => call.lang)).toEqual(wordCalls.map(() => target.tag))
            expect(wordCalls.every(call => call.rate === 1.25 && call.voice === target.voice)).toBe(true)
            const wordReading = wordCalls.map(call => call.text).join(' ')
            expect(wordReading).toContain(target.original + 'serendipity')
            expect(wordReading.indexOf('From an older name for an island.')).toBeLessThan(wordReading.indexOf(INLINE_SENTENCES[0]!))
            expect(wordReading).not.toMatch(/Word:|Meanings:|Examples:|Translation:|Etymology:|\[English\]|ˌsɛrən/)
            if (surface === 'Quick') {
                await expect(card(page).locator('.ai-card__direction')).toHaveText((target.locale === 'en' ? 'English' : '英语') + ' → ' + target.name)
                await expect(card(page).locator('.ai-card__handle')).toHaveAttribute('title', (target.locale === 'en' ? 'English' : '英语') + ' → ' + target.name)
                const copyButton = card(page).getByRole('button', { name: /^(Copy|复制)$/, exact: true })
                await expect(copyButton).toHaveClass(/ai-btn--icon/)
                await expect(copyButton).toHaveText('')
                await expect(copyButton).toHaveAttribute('title', target.locale === 'en' ? 'Copy translation' : '复制译文')
                if (layout === 'compact') await card(page).locator('.ai-card__layout').click()
                await expect(card(page).getByRole('button', { name: /^(Open in side panel|在侧边栏中打开)$/, exact: true })).toHaveAttribute('title', target.locale === 'en' ? 'Open in side panel. A running translation will stop.' : '在侧边栏打开，正在进行的翻译会停止。')
                await selectQuickOriginal(page, 0, 5); await quickLookupButton(page).click()
            } else { await keyboardRange(page, page.locator('#workbench-input'), 0, 5); await page.locator('.lookup-submit').click() }
            await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-profile', 'context')
            await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'true')
            await expect(result.locator('.dictionary-definition h3')).toHaveText([target.context, target.sentence, target.idioms])
            const raw = inlineDictionaryOutput('Seren', true); await rawSpans(result, raw)
            await serviceWorker.evaluate(async () => {
                const settings = (await chrome.storage.local.get('settings')).settings as Settings
                settings.translation.targetLanguage = 'de'; settings.revision++; await chrome.storage.local.set({ settings })
            })
            const reading = await readEntireResult(scope.getByRole('button', { name: /^(Listen|朗读)$/, exact: true }), recording)
            const spoken = reading.map(call => call.text).join(' ')
            expect(spoken).toContain(target.context); expect(spoken).toContain(target.sentence); expect(spoken).toContain(target.idioms)
            expect(spoken).not.toMatch(/Word:|Meaning in context:|Sentence meaning:|Idioms and collocations:|Examples:|Translation:|\[English\]|ˌsɛrən/)
            expect(reading.every(call => call.lang === target.tag && call.voice === target.voice && call.rate === 1.25)).toBe(true)
            const beforeSpeech = (await recording.calls()).length
            await result.locator('.inline-speech').first().click()
            await expect.poll(async () => (await recording.calls()).length).toBe(beforeSpeech + 1)
            expect((await recording.calls()).at(-1)).toMatchObject({ text: 'Seren', lang: 'en-US' })
            await result.locator('.inline-speech').nth(1).click()
            await expect.poll(async () => (await recording.calls()).length).toBe(beforeSpeech + 2)
            expect((await recording.calls()).at(-1)).toMatchObject({ text: INLINE_SENTENCES[0], lang: 'en-US' })
            await scope.getByRole('button', { name: /^(Back|后退)$/, exact: true }).click()
            await expect(result.locator('.dictionary-original-form')).toHaveText(target.original + 'serendipity')
            await scope.getByRole('button', { name: /^(Forward|前进)$/, exact: true }).click()
            await expect(result.locator('.dictionary-definition h3')).toHaveText([target.context, target.sentence, target.idioms])
            await copy(page, scope, raw)
            const storage = surface === 'Quick' ? await panel(context, extensionId) : page
            const saved = await rows(storage)
            expect(saved.history.map(row => row.result)).toContain(raw); expect(saved.history.map(row => row.result)).toContain(wordRaw)
            expect(saved.vocabulary).toHaveLength(0); expect(server.requests).toHaveLength(2)
            await page.screenshot({ path: info.outputPath('target-content-and-restored-result.png') })
        } finally { await isolated?.dispose() }
    })
}

test.describe('stable shared dictionary and original presentation', () => {
    for (const variant of variants) for (const surface of ['Panel', 'Quick'] as const) {
        test(`${surface} ${variant.locale}/${variant.layout} keeps first/meaning/example/final fonts and original Copy/speech/history`, async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker, server }, info) => {
            await configureProvider({ apiKey: 'sk-inline', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: variant.layout } })
            await serviceWorker.evaluate(async () => {
                const settings = (await chrome.storage.local.get('settings')).settings as Settings
                settings.revision++; settings.translation.targetLanguage = 'auto'; settings.rendering.wordHover = true
                await chrome.storage.local.set({ settings })
            })
            await recordPageSpeech(context)
            const page = surface === 'Panel' ? await panel(context, extensionId) : await openFixturePage('word')
            await page.setViewportSize({ width: variant.width, height: 780 })
            const recording = surface === 'Quick' ? await recordContentSpeech(context, page, extensionId) : undefined
            const release = server.holdNextStream(), result = surface === 'Panel' ? page.locator('.translation-result') : card(page).locator('.ai-card__result')
            const status = surface === 'Panel' ? page.locator('main') : card(page)
            try {
                if (surface === 'Panel') { await page.locator('#workbench-input').fill('Serendipitty'); await page.locator('.run-bar > button.primary').click() }
                else { await selectElementText(page, '#word'); await trigger(page).click() }
                await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'false')
                await expect(status).toHaveAttribute('data-status', 'streaming')
                const first = await fonts(result)
                expect(first['dictionary-result']).toBe(14 * variant.scale); expect(first['dictionary-term']).toBe(20 * variant.scale)
                await expect(result.locator('.inline-speech, [data-ai-word-text]')).toHaveCount(0)
                const language = surface === 'Panel' ? page.locator('.result-language') : card(page).locator('.result-language')
                await expect(language).toHaveAttribute('data-source-kind', 'assumed')
                if (surface === 'Quick') await expect(card(page).locator('.ai-card__handle')).toHaveAttribute('title', /自动互译|Automatic translation/)
                else await expect(language.locator('p').first()).toContainText(variant.locale === 'en' ? ' (Automatic translation)' : '（自动互译）')
                await page.screenshot({ path: info.outputPath('dictionary-first.png') })
                release()
                await expect(result.locator('.dictionary-definition')).toContainText('An unexpected, happy discovery.')
                const meaning = await fonts(result); expect(meaning['dictionary-definition']).toBe(14 * variant.scale)
                await expect(result.locator('.dictionary-examples')).toContainText(INLINE_SENTENCES[0]!)
                const example = await fonts(result); expect(example['dictionary-examples']).toBe(13 * variant.scale)
                await expect(status).toHaveAttribute('data-status', 'completed')
                const final = await fonts(result)
                expect(final['dictionary-result']).toBe(first['dictionary-result']); expect(final['dictionary-definition']).toBe(meaning['dictionary-definition']); expect(final['dictionary-examples']).toBe(example['dictionary-examples'])
                await (surface === 'Panel' ? page.locator('main') : card(page).locator('.ai-card__body')).evaluate(node => { (node as HTMLElement).style.width = 'calc(100% - .5px)' })
                const raw = inlineDictionaryOutput(); await rawSpans(result, raw)
                await expect(result.locator('.inline-speech')).toHaveCount(4)
                for (const button of [...await result.locator('.inline-speech').all(), result.locator('.dictionary-pos')]) await expect(button).toHaveCSS('color', variant.theme === 'light' ? 'rgb(37, 99, 235)' : 'rgb(122, 174, 255)')
                const before = await rows(surface === 'Panel' ? page : await panel(context, extensionId))
                expect(before.history[0]?.result).toBe(raw)
                await result.locator('.inline-speech').first().click(); await result.locator('.inline-speech').nth(1).click()
                const calls = () => recording ? recording.calls() : pageSpeech(page)
                await expect.poll(async () => (await calls()).map(call => call.text)).toEqual(['serendipity', INLINE_SENTENCES[0]])
                await copy(page, surface === 'Panel' ? page : card(page), raw)
                expect(server.requests).toHaveLength(1)
                await info.attach('stable-dictionary-fonts', { body: JSON.stringify({ variant, surface, first, meaning, example, final }), contentType: 'application/json' })
                await page.screenshot({ path: info.outputPath('dictionary-complete.png') })
            } finally { release(); await recording?.dispose() }
        })
    }

    for (const variant of variants) for (const surface of ['Panel', 'Quick original', 'Quick page'] as const) {
        test(`${surface} ${variant.locale} uses context fields, exact ranges and a silent zero-request Back`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-inline', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: variant.layout } })
            const page = surface === 'Panel' ? await panel(context, extensionId) : await openFixturePage(surface === 'Quick page' ? 'page-context' : 'quick-contextual')
            await page.setViewportSize({ width: variant.width, height: 780 })
            let source = QUICK_CONTEXT_SOURCE
            const result = surface === 'Panel' ? page.locator('.translation-result') : card(page).locator('.ai-card__result')
            if (surface === 'Panel') { await page.locator('#workbench-input').fill(source); await page.locator('.run-bar > button.primary').click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed') }
            else if (surface === 'Quick original') await chooseQuickSource(page, '#source')
            else await selectPageContextWord(page, '#second-word')
            await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'true')
            const parent = await result.textContent()
            const release = server.holdNextStream()
            try {
                if (surface === 'Panel') {
                    await keyboardRange(page, page.locator('#workbench-input'), 4, 8)
                    await expect(page.locator('.lookup-submit')).toBeEnabled(); await page.locator('.lookup-submit').click()
                } else if (surface === 'Quick original') {
                    const expand = card(page).getByRole('button', { name: /^(Show the full card|展开完整卡片)$/ })
                    if (await expand.count()) await expand.click()
                    await selectQuickOriginal(page, 4, 8); await expect(quickLookupButton(page)).toBeEnabled(); await quickLookupButton(page).click()
                } else {
                    await openPageContextGroup(page)
                    await expect(card(page).locator('.ai-card__menu hr + button')).toHaveText(variant.locale === 'en' ? 'Look up with page context' : '网页语境查词')
                    await expect(card(page).locator('.ai-card__lookup-actions')).toBeHidden()
                    await pageContextView(page).focus(); await page.keyboard.press('Enter')
                    source = await pageContextText(page).textContent() ?? ''
                    await expect(card(page).locator('[id$="-scope"]')).toHaveCount(0)
                    expect(await card(page).locator('.ai-card__page-preview').getAttribute('aria-describedby')).toBeNull()
                    await pageContextSend(page).click()
                }
                await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-profile', 'context')
                await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'false')
                expect((await fonts(result))['dictionary-result']).toBe(14 * variant.scale)
                release()
                await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'true')
                await expect(result.locator('.dictionary-term')).toHaveText('bank')
                await expect(result.locator('.dictionary-definition')).toHaveCount(3)
                await expect(result.locator('.dictionary-original-form, .dictionary-etymology')).toHaveCount(0)
                const raw = inlineDictionaryOutput('bank', true); await rawSpans(result, raw)
                await copy(page, surface === 'Panel' ? page : card(page), raw)
                const body = server.requests[1]!.body as { messages: { content: string }[] }
                const payload = JSON.parse(body.messages.at(-1)!.content) as { contextBefore: string; selectedWord: string; contextAfter: string; selectionStart: number; selectionEnd: number }
                const start = surface === 'Quick page' ? source.lastIndexOf('bank') : 4
                expect(payload).toEqual({ contextBefore: source.slice(0, start), selectedWord: 'bank', contextAfter: source.slice(start + 4), selectionStart: start, selectionEnd: start + 4 })
                const control = surface === 'Panel' ? page : card(page), storage = surface === 'Panel' ? page : await panel(context, extensionId)
                const before = await rows(storage)
                await control.getByRole('button', { name: /^(Back|后退)$/ }).click(); await expect(result).toHaveText(parent ?? '')
                await expect(control.getByText(/Restored task|已恢复任务|Page context is unavailable|无法取得可靠的网页语境/)).toHaveCount(0)
                if (surface !== 'Panel') {
                    await expect(pageContextView(page)).toHaveCount(0)
                    if (surface === 'Quick original') {
                        await selectQuickOriginal(page, 0, 3)
                        await expect(quickLookupButton(page)).toBeEnabled()
                    }
                    const field = quickOriginal(page)
                    await expect(field).toHaveAttribute('readonly', '')
                    await expect(field).toHaveAccessibleName(variant.locale === 'en' ? 'Original text (read only)' : '原文（只读）')
                    await expect(field).toHaveAttribute('title', variant.locale === 'en' ? 'Select a word to translate or look up' : '选词后可翻译或查词')
                    await expect(card(page).locator('[id$="-scope"]')).toHaveCount(0)
                }
                await control.getByRole('button', { name: /^(Forward|前进)$/ }).click(); await expect(result.locator('.dictionary-term')).toHaveText('bank')
                expect(server.requests).toHaveLength(2); expect(await rows(storage)).toEqual(before)
                if (surface === 'Quick page') {
                    await card(page).locator('.ai-card__header').getByRole('button', { name: /^(Close|关闭)$/ }).click()
                    await expect(card(page)).toHaveCount(0)
                    await selectPageContextWord(page, '#second-word')
                    await openPageContextGroup(page); await expect(pageContextView(page)).toBeVisible()
                    expect(server.requests).toHaveLength(2)
                }
                await page.screenshot({ path: info.outputPath('context-final.png') })
            } finally { release() }
        })
    }

    for (const variant of variants) test(`${variant.locale} records localize only display, keep a small detail gap, and Simple mode saves the original layout`, async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-inline', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: variant.layout } })
        await serviceWorker.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.revision++; settings.vocabulary.autoCollect = true; settings.rendering.markdown = false
            await chrome.storage.local.set({ settings })
        })
        const page = await panel(context, extensionId); await page.setViewportSize({ width: variant.width, height: 780 })
        await page.locator('#workbench-input').fill('Serendipitty'); await page.locator('.run-bar > button.primary').click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await page.locator('#workbench-input').fill('serendipity'.repeat(9)); await page.locator('.run-bar > button.primary').click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const before = await rows(page), raw = inlineDictionaryOutput(), prefix = variant.locale === 'en' ? 'Word: serendipity' : '词条：serendipity'
        expect(before.history[0]?.result).toBe(raw); expect(before.vocabulary[0]?.description).toBe(raw)
        for (const kind of ['history', 'vocabulary'] as const) {
            await page.getByRole('button', { name: kind === 'history' ? /^(History|历史记录)$/ : /^(Vocabulary|生词本)$/ }).click()
            const list = page.locator(kind === 'history' ? '.history-item' : '.vocabulary-item')
            await expect(list).toHaveCount(2)
            for (const row of await list.all()) {
                await expect(row.locator('.record-preview')).toContainText(prefix)
                await row.locator('.record-disclosure').click()
                await expect(row.locator(kind === 'history' ? '.history-result-full' : '.vocabulary-explanation')).toContainText(prefix)
                const gap = await row.evaluate(element => element.querySelector('.record-meta')!.getBoundingClientRect().top - element.querySelector('.record-preview')!.getBoundingClientRect().bottom)
                // 8px below the row, and the space that its first line leaves in the height of the icon button, which grows with the text.
                expect(gap).toBeGreaterThanOrEqual(8); expect(gap).toBeLessThanOrEqual(8 + 4 * variant.scale)
            }
            await page.screenshot({ path: info.outputPath(kind + '-details.png') })
        }
        const options = await context.newPage(); await options.setViewportSize({ width: variant.width, height: 780 }); await options.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(options, 'selection')
        const simple = options.getByRole('checkbox', { name: /^(Simple mode|简洁模式)$/ }), saved = async () => serviceWorker.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        await expect(simple).toBeChecked({ checked: variant.layout === 'compact' })
        const density = (await saved()).appearance.density
        for (const checked of [variant.layout !== 'compact', variant.layout === 'compact']) {
            await simple.focus(); await options.keyboard.press('Space'); await expect(simple).toBeChecked({ checked })
            await options.getByRole('button', { name: /^(Save changes|保存更改)$/ }).click()
            await expect.poll(async () => (await saved()).quickCard.layout).toBe(checked ? 'compact' : 'standard')
            expect((await saved()).appearance.density).toBe(density)
        }
        await options.reload(); await openGeneralGroup(options, 'selection'); await expect(simple).toBeChecked({ checked: variant.layout === 'compact' })
        await page.screenshot({ path: info.outputPath('records-preserved.png') }); await options.screenshot({ path: info.outputPath('simple-mode.png') })
        const other = variant.locale === 'en' ? 'zh-CN' : 'en'
        await serviceWorker.evaluate(async language => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.revision++; settings.appearance.language = language as Settings['appearance']['language']; await chrome.storage.local.set({ settings })
        }, other)
        await expect(page.locator('.vocabulary-description').first()).toContainText(other === 'en' ? 'Word: serendipity' : '词条：serendipity')
        expect(await rows(page)).toEqual(before); expect(server.requests).toHaveLength(2)
    })

    for (const variant of variants) test(`${variant.locale} History shows a saved entry with the text and the height that it has in Vocabulary`, async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-inline', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize })
        await serviceWorker.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.revision++; settings.vocabulary.autoCollect = true; await chrome.storage.local.set({ settings })
        })
        const page = await panel(context, extensionId); await page.setViewportSize({ width: variant.width, height: 780 })
        await page.locator('#workbench-input').fill('Serendipitty'); await page.locator('.run-bar > button.primary').click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const shown: { text: string; width: number; height: number }[] = []
        for (const kind of ['history', 'vocabulary'] as const) {
            await page.getByRole('button', { name: kind === 'history' ? /^(History|历史记录)$/ : /^(Vocabulary|生词本)$/ }).click()
            await page.locator(`.${kind}-item .record-disclosure`).click()
            const entry = page.locator(kind === 'history' ? '.history-result-full .ai-markdown' : '.vocabulary-explanation .ai-markdown')
            await expect(entry.locator('ol > li')).toHaveCount(3)
            shown.push(await entry.evaluate((node: HTMLElement) => { const { width, height } = node.getBoundingClientRect(); return { text: node.innerText, width, height } }))
            await page.screenshot({ path: info.outputPath(kind + '-entry.png') })
        }
        expect(shown[0]).toEqual(shown[1])
    })
})


test.describe('resilient dictionary parsing and partial degradation', () => {
    const quickCases = [
        { locale: 'zh-CN', theme: 'light', fontSize: 'default', width: 920, scale: 1, file: 'resilient-quick-zh.png', headings: ['语境释义', '句意'] },
        { locale: 'en', theme: 'dark', fontSize: 'large', width: 320, scale: 1.25, file: 'resilient-quick-en-narrow.png', headings: ['Meaning in context', 'Sentence meaning'] },
    ] as const

    for (const variant of quickCases) {
        test(`Quick ${variant.locale} ${variant.theme} renders technical identifiers, format drift and tail cleanly`, async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker }, info) => {
            await configureProvider({ apiKey: 'sk-inline-resilient', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: 'standard', startPinned: true } })
            await serviceWorker.evaluate(async locale => {
                const settings = (await chrome.storage.local.get('settings')).settings as Settings
                settings.revision++
                settings.translation = { ...settings.translation, sourceLanguage: 'en', targetLanguage: locale === 'zh-CN' ? 'zh-Hans' : 'en' }
                await chrome.storage.local.set({ settings })
            }, variant.locale)
            await recordPageSpeech(context)
            const page = await openFixturePage('word')
            await page.setViewportSize({ width: variant.width, height: 780 })
            const recording = await recordContentSpeech(context, page, extensionId)
            try {
                await selectElementText(page, '#word')
                await trigger(page).click()
                await expect(card(page)).toHaveAttribute('data-status', 'completed')
                const result = card(page).locator('.ai-card__result')
                await expect(result.locator('.dictionary-fallback')).toHaveCount(0)
                await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-profile', 'context')
                await expect(result.locator('.dictionary-term')).toHaveText('single entry')
                await expect(result.locator('.dictionary-definition h3')).toHaveText([...variant.headings])
                await expect(result.locator('.dictionary-definition').nth(1)).toContainText('codex-x86_64-unknown-linux-musl')
                await expect(result.locator('.dictionary-tail')).toHaveText('Note: Additional model remark after examples.')
                const raw = resilientContextualOutput('single entry')
                await rawSpans(result, raw)
                await expect(result.locator('.inline-speech')).toHaveCount(3)
                const firstExample = 'Extract the single entry from `codex-x86_64-unknown-linux-musl.tar.gz`.'
                const exampleSpeech = result.locator('.inline-speech').nth(1)
                await expect(exampleSpeech).toHaveAttribute('title', new RegExp(firstExample.replaceAll('.', '\\.')))
                await exampleSpeech.click()
                await expect.poll(async () => (await recording.calls()).length).toBe(1)
                expect((await recording.calls())[0]?.text).toBe(splitSpeechText(firstExample)[0])
                await copy(page, card(page), raw)
                await page.screenshot({ path: info.outputPath(variant.file) })
            } finally { await recording.dispose() }
        })
    }

    test('Side Panel renders technical identifiers, format drift and tail cleanly', async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-inline-resilient', language: 'zh-CN', theme: 'light', fontSize: 'default' })
        await serviceWorker.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.revision++
            settings.translation = { ...settings.translation, sourceLanguage: 'en', targetLanguage: 'zh-Hans' }
            await chrome.storage.local.set({ settings })
        })
        await recordPageSpeech(context)
        const page = await panel(context, extensionId)
        await page.setViewportSize({ width: 420, height: 780 })
        await page.locator('#workbench-input').fill('single entry')
        await page.locator('.run-bar > button.primary').click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const result = page.locator('.translation-result')
        await expect(result.locator('.dictionary-fallback')).toHaveCount(0)
        await expect(result.locator('.dictionary-result')).toHaveAttribute('data-dictionary-profile', 'context')
        await expect(result.locator('.dictionary-term')).toHaveText('single entry')
        await expect(result.locator('.dictionary-definition h3')).toHaveText(['语境释义', '句意'])
        await expect(result.locator('.dictionary-tail')).toHaveText('Note: Additional model remark after examples.')
        const raw = resilientContextualOutput('single entry')
        await rawSpans(result, raw)
        await expect(result.locator('.inline-speech')).toHaveCount(3)
        await copy(page, page, raw)
        await page.screenshot({ path: info.outputPath('resilient-panel.png') })
    })
})
