import { mkdirSync, writeFileSync } from 'node:fs'
import type { Locator } from '@playwright/test'
import { nativeContextualVisibility } from '../fixtures/native-contextual-visibility'
import type { Locale, Settings } from '@limid/contracts'
import { AUTO_LOOKUP_DELAY } from '../../src/features/contextual-lookup/auto-lookup-controller'
import { expect, test as extensionTest, retryTranslation, tabToControl } from '../fixtures/extension'
import { AUTO_SOURCE, assertAutomaticRequest, automaticSurface as createAutomaticSurface, lookupPreferences, mouseAutomaticWord, selectAutomaticOriginal, settleAutomatic, type LookupSurface } from '../fixtures/automatic-contextual-lookup'
import { lookupClock } from '../fixtures/lookup-clock'
import { wordData } from '../fixtures/word-hover'

type ClockedSurface = Awaited<ReturnType<typeof createAutomaticSurface>> & { clock: Awaited<ReturnType<typeof lookupClock>>; waiting: Locator }

// Freeze the lookup timer before any trusted gesture, including intermediate keyboard ranges.
const test = extensionTest.extend<{ automaticSurface: (surface: LookupSurface, locale?: Locale, text?: string) => Promise<ClockedSurface> }>({
    automaticSurface: async ({ context, extensionId, server }, use) => {
        const clocks: ClockedSurface['clock'][] = []
        try {
            await use(async (surface, locale, text) => {
                const ui = await createAutomaticSurface(surface, context, extensionId, server, locale, text), clock = await lookupClock(ui, extensionId)
                clocks.push(clock)
                return { ...ui, clock, waiting: ui.root.locator(surface === 'panel' ? '.lookup-automatic-row [role="status"]' : '.ai-card__lookup-automatic [role="status"]') }
            })
        } finally { for (const clock of clocks.reverse()) await clock.dispose() }
    },
})

test('copying the current term cancels a different pending lookup', async ({ configureProvider, automaticSurface, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const ui = await automaticSurface('quick')
    await ui.automatic.check()
    await selectAutomaticOriginal(ui)
    await expect(ui.waiting).toBeVisible()
    await ui.clock.runFor(AUTO_LOOKUP_DELAY)
    await settleAutomatic(ui, server, 2)
    await selectAutomaticOriginal(ui, 15, 20)
    await expect(ui.waiting).toBeVisible()
    await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1)
    await ui.identity.getByRole('button', { name: 'Copy selected text' }).click()
    await expect(ui.identity.getByRole('button', { name: 'Selected text copied' })).toBeVisible()
    await expect(ui.waiting).toBeHidden()
    await ui.clock.runFor(AUTO_LOOKUP_DELAY + 1)
    await expect(ui.identity).toContainText('bank')
    expect(server.requests).toHaveLength(2)
})

for (const surface of ['panel', 'quick'] as const) {
    test.describe(`${surface} automatic contextual selection`, () => {
        for (const locale of ['en', 'zh-CN'] as const) test(`opt-in ${locale} keeps one request and cached parent/range identities`, async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme: locale === 'en' ? 'light' : 'dark', fontSize: locale === 'en' ? 'default' : 'large', density: 'compact' })
            const ui = await automaticSurface(surface, locale), before = server.requests.length
            expect(await ui.automatic.isChecked()).toBe(false); await selectAutomaticOriginal(ui)
            await ui.clock.runFor(AUTO_LOOKUP_DELAY + 100); expect(server.requests).toHaveLength(before)
            await ui.automatic.check(); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 100); expect(server.requests).toHaveLength(before)
            await selectAutomaticOriginal(ui, AUTO_SOURCE.lastIndexOf('bank'), AUTO_SOURCE.lastIndexOf('bank') + 4)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1); expect(server.requests).toHaveLength(before)
            await ui.clock.runFor(1)
            await settleAutomatic(ui, server, before + 1); assertAutomaticRequest(server, AUTO_SOURCE, AUTO_SOURCE.lastIndexOf('bank'), AUTO_SOURCE.lastIndexOf('bank') + 4)
            expect(await ui.automatic.isChecked()).toBe(true)
            await ui.back.click(); await expect(ui.field).toHaveValue(AUTO_SOURCE)
            expect(await ui.automatic.isChecked()).toBe(true)
            await ui.forward.click(); await expect(ui.identity).toContainText('bank')
            await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before + 1)
            expect(await ui.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
        })

        test('trusted mouse double click uses the existing complete source once after the stability period', async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            await ui.automatic.check(); await mouseAutomaticWord(ui)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1); expect(server.requests).toHaveLength(before)
            await ui.clock.runFor(1)
            await settleAutomatic(ui, server, before + 1); assertAutomaticRequest(server)
        })

        test('each new trusted keyboard range restarts the stability period before one final request', async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            await ui.automatic.check(); await selectAutomaticOriginal(ui, 4, 5)
            for (let end = 5; end <= 8; end++) {
                await expect(ui.field).toHaveJSProperty('selectionEnd', end)
                await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1)
                expect(server.requests).toHaveLength(before)
                if (end < 8) await ui.page.keyboard.press('Shift+ArrowRight')
            }
            await ui.clock.runFor(1); await settleAutomatic(ui, server, before + 1); assertAutomaticRequest(server)
        })

        for (const action of ['copy', 'blur', 'off', 'clear-or-menu'] as const) test(`${action} cancels a pending local selection and returning never replays it`, async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            await ui.automatic.check(); await selectAutomaticOriginal(ui)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1); expect(server.requests).toHaveLength(before)
            if (action === 'copy') await ui.page.keyboard.press('Control+c')
            else if (action === 'blur') await ui.page.keyboard.press('Tab')
            else if (action === 'off') await ui.automatic.uncheck()
            else if (surface === 'panel') await ui.field.clear()
            else await ui.root.locator('.ai-card__picker').click()
            await expect(ui.waiting).toBeHidden(); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before)
            await ui.page.bringToFront()
            if (action === 'off') await ui.automatic.check()
            if (action === 'clear-or-menu' && surface === 'quick') await ui.page.keyboard.press('Escape')
            await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before)
        })

        test('synthetic events, select-all, copy and IME do not arm a request', async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            await ui.automatic.check()
            await ui.field.evaluate(element => {
                const field = element as HTMLTextAreaElement; field.focus(); field.setSelectionRange(4, 8)
                field.dispatchEvent(new Event('select', { bubbles: true }))
                field.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, isPrimary: true, button: 0 }))
                field.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, isPrimary: true, button: 0 }))
                field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight', shiftKey: true }))
                field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight', shiftKey: true }))
                field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
                field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
            })
            await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before)
            await ui.field.focus(); await ui.page.keyboard.press('Control+a'); await ui.page.keyboard.press('Control+c')
            await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before)
        })

        test('Tab and Enter at a pending deadline accept exactly the existing manual query', async ({ configureProvider, context, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' })
            await lookupPreferences(context).check()
            const ui = await automaticSurface(surface), before = server.requests.length
            await selectAutomaticOriginal(ui)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1)
            expect(server.requests).toHaveLength(before)
            await tabToControl(ui.page, ui.manual)
            await expect(ui.waiting).toBeHidden(); await ui.clock.runFor(1)
            expect(server.requests).toHaveLength(before)
            await expect(ui.manual).toBeFocused(); await ui.page.keyboard.press('Enter')
            await settleAutomatic(ui, server, before + 1); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before + 1); assertAutomaticRequest(server)
        })

        test('configuration change cancels the old intention; a fresh gesture uses the new target', async ({ configureProvider, context, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            await ui.automatic.check(); await selectAutomaticOriginal(ui)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1)
            const inspector = context.pages().find(page => page.url().endsWith('/options.html'))!
            await inspector.evaluate(async () => { const local = await chrome.storage.local.get('settings'); const settings = local.settings as Settings; settings.translation.targetLanguage = 'fr'; settings.revision += 1; await chrome.storage.local.set({ settings }) })
            await expect(ui.waiting).toBeHidden(); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before)
            await selectAutomaticOriginal(ui, AUTO_SOURCE.lastIndexOf('bank'), AUTO_SOURCE.lastIndexOf('bank') + 4)
            await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY); await settleAutomatic(ui, server, before + 1)
            const stores = await wordData(inspector)
            expect(stores.history.find(item => item.contextualLookup)?.targetLanguage).toBe(surface === 'panel' ? 'zh-Hans' : 'fr')
        })

        test('a busy query does not queue a second selection; Stop and same-range selection never auto Retry', async ({ configureProvider, automaticSurface, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
            const release = server.holdNextStream()
            try {
                await ui.automatic.check(); await selectAutomaticOriginal(ui)
                await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY); await expect.poll(() => server.requests.length).toBe(before + 1)
                await expect(ui.root).toHaveAttribute('data-status', 'streaming')
                if (surface === 'quick') await selectAutomaticOriginal(ui, AUTO_SOURCE.lastIndexOf('bank'), AUTO_SOURCE.lastIndexOf('bank') + 4)
                await ui.automatic.uncheck(); await ui.root.getByRole('button', { name: 'Stop', exact: true }).click()
                release(); await expect(ui.root).toHaveAttribute('data-status', 'cancelled')
                await ui.automatic.check(); await selectAutomaticOriginal(ui); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(before + 1)
                await retryTranslation(ui.root)
                await settleAutomatic(ui, server, before + 2)
            } finally { release() }
        })
    })
}

test('Panel automatic lookup captures an unrun draft with its displayed parent result', async ({ configureProvider, context, automaticSurface, server }) => {
    await configureProvider({ apiKey: 'sk-hover-normal' })
    const inspector = context.pages().find(page => page.url().endsWith('/options.html'))!
    await inspector.evaluate(async () => { const local = await chrome.storage.local.get('settings'), settings = local.settings as Settings; settings.rendering = { wordHover: true, markdown: false, lookupAutomatically: false, readLookupAloud: false }; settings.vocabulary.autoCollect = true; await chrome.storage.local.set({ settings }) })
    const ui = await automaticSurface('panel')
    await ui.root.getByRole('button', { name: 'Translate', exact: true }).click(); await expect(ui.root).toHaveAttribute('data-status', 'completed')
    const result = await ui.page.locator('.translation-result').textContent(), draft = AUTO_SOURCE + ' Edited draft.'
    await ui.automatic.check(); await ui.field.fill(draft); await expect(ui.page.locator('.translation-result')).toHaveText(result!)
    await selectAutomaticOriginal(ui); await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY)
    await settleAutomatic(ui, server, 2); assertAutomaticRequest(server, draft)
    await ui.back.click(); await expect(ui.field).toHaveValue(draft); await expect(ui.page.locator('.translation-result')).toHaveText(result!)
    await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150); expect(server.requests).toHaveLength(2)
    const stores = await wordData(inspector); expect(stores.vocabulary.filter(item => item.term === 'bank')).toHaveLength(1)
})

for (const surface of ['panel', 'quick'] as const) {
    test(surface + ' automatic ranges reject 101 characters and collapsed intent, then accept 100 unchanged units', async ({ configureProvider, automaticSurface, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const text = 'Prefix ' + 'a'.repeat(101) + ' tail.', ui = await automaticSurface(surface, 'en', text), before = server.requests.length
        await ui.automatic.check(); await selectAutomaticOriginal(ui, 7, 108)
        await expect(ui.waiting).toBeHidden(); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150)
        expect(server.requests).toHaveLength(before)
        await selectAutomaticOriginal(ui, 7, 107); await expect(ui.waiting).toBeVisible(); await ui.page.keyboard.press('ArrowLeft')
        await expect(ui.waiting).toBeHidden(); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150)
        expect(server.requests).toHaveLength(before)
        await selectAutomaticOriginal(ui, 7, 107); await expect(ui.waiting).toBeVisible()
        await ui.clock.runFor(AUTO_LOOKUP_DELAY - 1); expect(server.requests).toHaveLength(before)
        await ui.clock.runFor(1); await settleAutomatic(ui, server, before + 1, 'a'.repeat(100)); assertAutomaticRequest(server, text, 7, 107)
    })
    test(surface + ' automatic failed current context never replays and explicit Retry keeps its occurrence', async ({ configureProvider, context, automaticSurface, server }) => {
        await configureProvider({ apiKey: 'sk-ok' }); const ui = await automaticSurface(surface), before = server.requests.length
        const inspector = context.pages().find(page => page.url().endsWith('/options.html'))!
        await ui.automatic.check('sk-cut'); await selectAutomaticOriginal(ui); await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(AUTO_LOOKUP_DELAY)
        await expect(ui.root).toHaveAttribute('data-status', 'failed')
        expect(server.requests).toHaveLength(before + 1); await selectAutomaticOriginal(ui); await ui.clock.runFor(AUTO_LOOKUP_DELAY + 150)
        expect(server.requests).toHaveLength(before + 1)
        await retryTranslation(ui.root)
        await expect.poll(() => server.requests.length).toBe(before + 2)
        await expect(ui.root).toHaveAttribute('data-status', 'failed'); assertAutomaticRequest(server)
        expect((await wordData(inspector)).history.filter(row => row.contextualLookup)).toHaveLength(0)
    })
}

for (const surface of ['panel', 'quick'] as const) for (const beforeHideDelayMs of [0, 750]) test(surface + ' native hidden document cancels without restoring a request' + (beforeHideDelayMs ? ' after a slow native transition' : ''), async ({ server }) => {
    const proof = await nativeContextualVisibility(surface, server, beforeHideDelayMs)
    expect(proof.before.visibility).toBe('visible'); expect(proof.hidden.visibility).toBe('hidden'); expect(proof.restored.visibility).toBe('visible')
    expect(proof.hidden.waiting).toBe(''); expect(proof.restored.waiting).toBe('')
    expect(proof.hidden.term).toBe(''); expect(proof.restored.term).toBe('')
    expect(proof.before.elapsed).toBe(AUTO_LOOKUP_DELAY - 1); expect(proof.before.deadlinePassed).toBe(false)
    expect(proof.hidden.trusted).toBe(true); expect(proof.hidden.elapsed).toBe(proof.before.elapsed)
    expect(proof.restored.elapsed).toBe(proof.before.elapsed); expect(proof.restored.deadlinePassed).toBe(false)
    expect(proof.atDeadline.elapsed).toBe(AUTO_LOOKUP_DELAY); expect(proof.atDeadline.deadlinePassed).toBe(true)
    expect(proof.afterDeadline.elapsed).toBe(AUTO_LOOKUP_DELAY + 150)
    expect(proof.finalRequests).toBe(proof.baselineRequests)
    mkdirSync('.output/e2e/automatic-contextual-lookup', { recursive: true })
    writeFileSync('.output/e2e/automatic-contextual-lookup/' + surface + '-visibility' + (beforeHideDelayMs ? '-slow' : '') + '.json', JSON.stringify(proof, null, 2))
})
