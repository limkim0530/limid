import type { Page } from '@playwright/test'
import { card, expect, selectedControlText, test, trigger } from '../fixtures/extension'

const META = 4, SHIFT = 8

/**
 * macOS sends no `keyup` for a key pressed with Command, only for the modifiers. These trusted events leave it out
 * the same way; `command` is the editing command macOS would run for the shortcut. The order of events is what is
 * tested here, not a Mac.
 */
async function pressWithCommand(page: Page, key: string, command: string, shift = false): Promise<{ release: () => Promise<void> }> {
    const cdp = await page.context().newCDPSession(page)
    const held = META | (shift ? SHIFT : 0)
    const windowsVirtualKeyCode = { a: 65, ArrowRight: 39 }[key]!
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, modifiers: META })
    if (shift) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: held })
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key === 'a' ? 'KeyA' : key, windowsVirtualKeyCode, modifiers: held, commands: [command] })
    return { release: async () => {
        if (shift) await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: META })
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, modifiers: 0 })
        await cdp.detach()
    } }
}

test.describe('316 keyboard selections made with Command', () => {
    test('Cmd+A on a page shows the trigger once Command is released, and it translates the page', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage()
        const keys = await pressWithCommand(page, 'a', 'selectAll')
        await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(20)
        await expect(trigger(page)).toHaveCount(0)
        await keys.release()
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(1)
    })

    test('Cmd+Shift+Arrow in a text field shows the trigger once both keys are up, Shift first', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage()
        // Not placed with a key: the check after its release would report the selection that follows.
        await page.locator('#ta').evaluate(field => { (field as HTMLTextAreaElement).focus(); (field as HTMLTextAreaElement).setSelectionRange(0, 0) })
        const keys = await pressWithCommand(page, 'ArrowRight', 'moveToEndOfLineAndModifySelection', true)
        await expect.poll(async () => (await selectedControlText(page, '#ta')).length).toBeGreaterThan(3)
        await expect(trigger(page)).toHaveCount(0)
        await keys.release()
        await expect(trigger(page)).toBeVisible()
    })
})
