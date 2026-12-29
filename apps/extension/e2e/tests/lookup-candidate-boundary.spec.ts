import { test, expect } from '../fixtures/extension'
import { automaticSurface, mouseAutomaticWord, selectAutomaticOriginal, settleAutomatic, assertAutomaticRequest, AUTO_SOURCE } from '../fixtures/automatic-contextual-lookup'
import { wordData } from '../fixtures/word-hover'
import { lookupClock } from '../fixtures/lookup-clock'
import { AUTO_LOOKUP_DELAY } from '../../src/features/contextual-lookup/auto-lookup-controller'
import { quickLookupWorld } from '../fixtures/quick-contextual-lookup'
import { recordContentSpeech } from '../fixtures/inline-speech'
import { expectSelectionBar } from '../fixtures/selection-bar'

async function hiddenNotification(ui: Awaited<ReturnType<typeof automaticSurface>>, extensionId: string, hidden: boolean) {
    // Document overrides belong to their execution world; native visibility is verified separately.
    const expression = `(() => { ${hidden ? "Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })" : "Reflect.deleteProperty(document, 'visibilityState')"}; document.dispatchEvent(new Event('visibilitychange')); })()`
    if (ui.surface === 'quick') {
        const world = await quickLookupWorld(ui.page, extensionId)
        try { await world.evaluate(expression) } finally { await world.dispose() }
    } else await ui.page.evaluate(hidden => {
        if (hidden) Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        else Reflect.deleteProperty(document, 'visibilityState')
        document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
}

test('the original speaker stays below the scrollport and a press cancels a pending lookup without moving', async ({ configureProvider, context, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
    let recording: Awaited<ReturnType<typeof recordContentSpeech>> | undefined
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const text = (AUTO_SOURCE + ' ').repeat(14).trim()
    const ui = await automaticSurface('quick', context, extensionId, server, 'en', text, async page => {
        recording = await recordContentSpeech(context, page, extensionId)
    })
    if (!recording) throw new Error('The speech adapter was not installed')
    const clock = await lookupClock(ui, extensionId)
    try {
        const { page, root, field } = ui
        const speaker = root.locator('.ai-card__speak-source')
        await expect(speaker).toHaveAccessibleName('Listen to original')
        await ui.automatic.check()
        await selectAutomaticOriginal(ui)
        await expect(root.locator('.ai-card__lookup-automatic [role=status]')).toBeVisible()
        await expectSelectionBar(root, 'Look up', 'bank')
        await clock.runFor(AUTO_LOOKUP_DELAY - 1)
        const before = (await speaker.boundingBox())!, source = (await field.boundingBox())!
        expect(before.y).toBeGreaterThanOrEqual(source.y + source.height)
        await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
        await page.mouse.down()
        await expect(ui.manual).toBeHidden()
        expect(await speaker.boundingBox()).toEqual(before)
        await page.mouse.up()
        await expect(speaker).toHaveAttribute('aria-pressed', 'true')
        // Speech starts with a four-sentence chunk. Stopping it must also prevent the next chunk.
        const first = (AUTO_SOURCE + ' ').repeat(4).trim()
        expect(await recording.calls()).toMatchObject([{ text: first, cancelled: false }])
        await clock.runFor(AUTO_LOOKUP_DELAY + 1)
        expect(server.requests).toHaveLength(1)
        const playing = await speaker.boundingBox()
        await field.hover(); await page.mouse.wheel(0, 2000)
        await expect.poll(() => field.evaluate(node => node.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop < 1)).toBe(true)
        expect(await speaker.boundingBox()).toEqual(playing)
        await speaker.click()
        await expect(speaker).toHaveAttribute('aria-pressed', 'false')
        expect((await recording.calls())[0]?.cancelled).toBe(true)
        await recording.finish(0)
        await expect(speaker).toHaveAccessibleName('Listen to original')
        expect(await recording.calls()).toHaveLength(1)
        const copy = root.getByRole('button', { name: 'Copy original', exact: true })
        await expect(copy).toHaveText('')
        await copy.click()
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text)
        expect(server.requests).toHaveLength(1)
    } finally { await clock.dispose(); await recording.dispose() }
})

for (const surface of ['panel', 'quick'] as const) {
    for (const gesture of ['mouse', 'keyboard'] as const) test(`${surface} preserves real ${gesture} blur to submit and sends once`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const ui = await automaticSurface(surface, context, extensionId, server), before = server.requests.length
        await ui.field.evaluate(element => {
            element.addEventListener('blur', event => element.ownerDocument.documentElement.setAttribute('data-submit-blur', String(((event as FocusEvent).relatedTarget as HTMLElement | null)?.tagName === 'BUTTON')))
        })
        if (gesture === 'mouse') await mouseAutomaticWord(ui)
        else { await selectAutomaticOriginal(ui); await ui.page.keyboard.press('Tab'); await expect(ui.root.getByRole('button', { name: 'Translate selected text' })).toBeFocused(); await ui.page.keyboard.press('Tab'); await expect(ui.manual).toBeFocused() }
        await expect(ui.manual).toBeEnabled()
        if (gesture === 'mouse') await ui.manual.click()
        else await ui.page.keyboard.press('Enter')
        await settleAutomatic(ui, server, before + 1); assertAutomaticRequest(server)
        await expect(ui.page.locator('html')).toHaveAttribute('data-submit-blur', 'true')
        await ui.identity.scrollIntoViewIfNeeded()
        await expect(ui.identity).toContainText('bank')
        expect(server.requests).toHaveLength(before + 1)
    })

    for (const action of ['outside-button', 'blank', 'direct-blur', 'submit-tab', 'window-blur', 'hidden'] as const) test(`${surface} ${action} clears a candidate and retains the executed task`, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        await context.grantPermissions(['clipboard-write'])
        const ui = await automaticSurface(surface, context, extensionId, server)
        await selectAutomaticOriginal(ui); await ui.manual.click(); await settleAutomatic(ui, server, surface === 'panel' ? 1 : 2)
        const inspector = context.pages().find(page => page.url().endsWith('/options.html'))!
        const result = ui.root.locator(surface === 'panel' ? '.translation-result' : '.ai-card__result')
        await expect(result.locator('.ai-markdown')).toBeVisible()
        await expect(result.locator('.ai-math')).toHaveAttribute('data-enhanced', 'math')
        const beforeResult = await result.textContent(), beforeCount = server.requests.length
        // Panel's already-issued snapshot save settles before checking candidate-only changes.
        if (surface === 'panel') await expect.poll(async () => {
            const sessions = (await wordData(inspector)).session
            return Object.values(sessions).some(value => (value as { draft?: { status?: string } }).draft?.status === 'completed')
        }).toBe(true)
        const beforeData = await wordData(inspector)
        const start = AUTO_SOURCE.lastIndexOf('bank')
        await selectAutomaticOriginal(ui, start, start + 4)
        await expect(ui.manual).toBeEnabled()
        const selected = ui.root.locator(surface === 'panel' ? '.lookup-candidate' : '.ai-card__lookup-actions span')
        await expect(selected).toHaveText('bank')
        if (action === 'outside-button') await ui.root.getByRole('button', { name: 'Copy', exact: true }).click()
        else if (action === 'blank') await ui.page.mouse.click(2, 2)
        else if (action === 'direct-blur') await ui.field.evaluate(element => (element as HTMLElement).blur())
        else if (action === 'submit-tab') { await ui.page.keyboard.press('Tab'); await expect(ui.root.getByRole('button', { name: 'Translate selected text' })).toBeFocused(); await expect(selected).toHaveText('bank')
            await ui.page.keyboard.press('Tab'); await expect(ui.manual).toBeFocused(); await ui.page.keyboard.press('Tab')
            await expect(ui.root.getByRole('button', { name: 'Cancel selection' })).toBeFocused()
            await ui.page.keyboard.press('Tab')
        }
        else if (action === 'window-blur') await ui.field.evaluate(() => window.dispatchEvent(new Event('blur')))
        else await hiddenNotification(ui, extensionId, true)
        await expect(selected).toBeHidden(); await expect(ui.manual).toBeDisabled()
        await ui.field.evaluate(element => {
            element.dispatchEvent(new Event('select', { bubbles: true }))
            element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab' }))
            element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
        })
        if (action === 'hidden') await hiddenNotification(ui, extensionId, false)
        await ui.field.focus(); await expect(selected).toBeHidden(); await expect(ui.manual).toBeDisabled()
        expect(await ui.field.inputValue()).toBe(AUTO_SOURCE.replace(/\r\n?/g, '\n'))
        await expect(result).toHaveText(beforeResult!)
        await expect(ui.identity).toContainText('bank'); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        expect(await ui.root.locator('.lookup-candidate-slot').evaluate(node => (node as HTMLElement).style.minHeight)).toBe('')
        expect(server.requests).toHaveLength(beforeCount)
        expect(await wordData(inspector)).toEqual(beforeData)
        await ui.page.screenshot({ path: info.outputPath('retained-task.png') })
        await selectAutomaticOriginal(ui, start, start + 4); await expect(ui.manual).toBeEnabled()
        await ui.manual.click(); await settleAutomatic(ui, server, beforeCount + 1)
        assertAutomaticRequest(server, AUTO_SOURCE, start, start + 4)
    })

    test(`${surface} clears on pointerdown while retaining the real external Copy click`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const ui = await automaticSurface(surface, context, extensionId, server)
        await selectAutomaticOriginal(ui); await ui.manual.click(); await settleAutomatic(ui, server, surface === 'panel' ? 1 : 2)
        const inspector = context.pages().find(page => page.url().endsWith('/options.html'))!
        const raw = (await wordData(inspector)).history.find(item => item.contextualLookup)?.result
        expect(raw).toBeTruthy()
        await selectAutomaticOriginal(ui, AUTO_SOURCE.lastIndexOf('bank'), AUTO_SOURCE.lastIndexOf('bank') + 4)
        const copy = ui.root.getByRole('button', { name: 'Copy', exact: true })
        await copy.scrollIntoViewIfNeeded()
        const before = (await copy.boundingBox())!
        await ui.page.mouse.move(before.x + before.width / 2, before.y + before.height / 2); await ui.page.mouse.down()
        await expect(ui.manual).toBeDisabled()
        const during = (await copy.boundingBox())!
        expect(Math.abs(during.x - before.x)).toBeLessThanOrEqual(.5); expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(.5)
        await ui.page.mouse.up()
        await expect.poll(() => ui.page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === 'win32' ? raw!.replaceAll('\n', '\r\n') : raw)
        expect(await ui.root.locator('.lookup-candidate-slot').evaluate(node => (node as HTMLElement).style.minHeight)).toBe('')
        expect(server.requests).toHaveLength(surface === 'panel' ? 1 : 2)
    })

    for (const action of ['leave', 'submit'] as const) test(`${surface} ${action} cancels automatic waiting across the 500ms deadline`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const ui = await automaticSurface(surface, context, extensionId, server)
        await ui.automatic.check()
        const clock = await lookupClock(ui, extensionId), before = server.requests.length
        try {
            await selectAutomaticOriginal(ui)
            const waiting = ui.root.locator(surface === 'panel' ? '.lookup-automatic-row [role="status"]' : '.ai-card__lookup-automatic [role="status"]')
            await expect(waiting).toBeVisible(); await clock.runFor(AUTO_LOOKUP_DELAY - 1)
            expect(server.requests).toHaveLength(before)
            await ui.page.keyboard.press('Tab'); await expect(ui.root.getByRole('button', { name: 'Translate selected text' })).toBeFocused(); await expect(waiting).toBeHidden()
            await ui.page.keyboard.press('Tab'); await expect(ui.manual).toBeFocused()
            if (action === 'leave') {
                await ui.page.keyboard.press('Tab')
                await expect(ui.root.getByRole('button', { name: 'Cancel selection' })).toBeFocused()
                await ui.page.keyboard.press('Tab')
            }
            await clock.runFor(1); expect(server.requests).toHaveLength(before)
            if (action === 'submit') {
                await expect(ui.manual).toBeEnabled(); await ui.page.keyboard.press('Enter')
                await settleAutomatic(ui, server, before + 1); assertAutomaticRequest(server)
            } else {
                await expect(ui.manual).toBeDisabled(); await ui.field.focus()
                await expect(ui.manual).toBeDisabled()
            }
            await clock.runFor(AUTO_LOOKUP_DELAY * 2)
            expect(server.requests).toHaveLength(before + (action === 'submit' ? 1 : 0))
        } finally { await clock.dispose() }
    })
}
