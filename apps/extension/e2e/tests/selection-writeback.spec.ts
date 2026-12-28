import type { Page } from '@playwright/test'
import { chooseQuickAction, card, expect, resizeViewport, selectControlText, selectElementText, test, trigger } from '../fixtures/extension'

const ORIGINAL = 'Before hello world after'
const RESULT = '敏捷的棕色狐狸跳过了懒狗。'
const EDITOR = '<p>Before <strong>Good morning</strong> after</p><p>Second line here</p>'

const write = (page: Page) => card(page).getByRole('button', { name: 'Write at cursor', exact: true })

async function openControlCard(page: Page, selector = '#ta') {
    await selectControlText(page, selector, 7, 18)
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
    await expect(card(page)).toBeVisible()
}

async function completed(page: Page) {
    await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
}

/** A plain contenteditable region; the extension must write through the browser's own editing engine. */
async function mountEditor(page: Page) {
    await page.evaluate((html) => {
        const editor = document.createElement('div')
        editor.id = 'ce'
        editor.contentEditable = 'true'
        editor.style.cssText = 'font:16px/1.6 sans-serif;width:420px;border:1px solid #888;padding:4px'
        editor.innerHTML = html
        document.body.prepend(editor)
    }, EDITOR)
    return page.locator('#ce')
}

test.describe('Live caret writeback', () => {
    test('switches to Polish, stops the old request and replaces only the textarea selection with an icon button', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        // Only the card's own disconnect can end the first request.
        server.holdNextStream()
        await openControlCard(page)
        await expect(write(page)).toBeDisabled()
        await expect(write(page)).toHaveClass(/ai-btn--icon/)
        await expect(write(page)).toHaveText('')
        await expect(write(page)).toHaveAttribute('title', 'Write at cursor')
        await expect.poll(() => server.requests.length).toBe(1)
        await chooseQuickAction(card(page), 'polish')
        await completed(page)
        await expect(write(page)).toBeEnabled()
        expect(server.requests).toHaveLength(2)
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        const body = server.requests[1]?.body as { messages: { content: string }[] }
        expect(body.messages.at(-1)?.content).toContain('hello world')
        expect(body.messages.at(-1)?.content).not.toContain('Before')
        await page.screenshot({ path: test.info().outputPath('writeback-light.png'), fullPage: true })
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(`Before ${RESULT} after`)
        expect(await page.locator('#ta').evaluate((field: HTMLTextAreaElement) => ({ start: field.selectionStart, end: field.selectionEnd, focused: document.activeElement === field }))).toEqual({ start: 7 + RESULT.length, end: 7 + RESULT.length, focused: true })
        await expect(page.locator('#in')).toHaveValue(ORIGINAL)
        await page.keyboard.press('Control+z')
        await expect(page.locator('#ta')).toHaveValue(ORIGINAL)
        expect(server.requests).toHaveLength(2)
    })

    for (const selector of ['#in', 'editing-widget #shadow-field']) {
        test(`replaces a selection in ${selector} and dispatches one composed input event`, async ({ configureProvider, openFixturePage }) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage('editing')
            await page.evaluate(() => {
                document.body.addEventListener('input', (event) => {
                    if (event.inputType !== 'insertText') return
                    document.body.dataset.replacements = String(Number(document.body.dataset.replacements ?? 0) + 1)
                    document.body.dataset.data = event.data ?? ''
                })
            })
            await openControlCard(page, selector)
            await completed(page)
            await write(page).click()
            await expect(card(page)).toHaveCount(0)
            await expect(page.locator(selector)).toHaveValue(`Before ${RESULT} after`)
            await expect(page.locator('body')).toHaveAttribute('data-replacements', '1')
            await expect(page.locator('body')).toHaveAttribute('data-data', RESULT)
        })
    }

    for (const selector of ['#react-ta', '#react-in']) {
        test(`updates real React controlled ${selector} state and survives a rerender`, async ({ configureProvider, openFixturePage }) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage('editing')
            await openControlCard(page, selector)
            await completed(page)
            await write(page).click()
            await expect(card(page)).toHaveCount(0)
            await expect(page.locator(selector)).toHaveValue(`Before ${RESULT} after`)
            await expect(page.locator(`${selector}-state`)).toHaveText(`Before ${RESULT} after`)
            await expect(page.locator(`${selector}-count`)).toHaveText('1')
            await page.getByRole('button', { name: 'Rerender 0', exact: true }).click()
            await expect(page.getByRole('button', { name: 'Rerender 1', exact: true })).toBeVisible()
            await expect(page.locator(selector)).toHaveValue(`Before ${RESULT} after`)
        })
    }

    test('writes at the live selection even after the page changed the field', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await openControlCard(page)
        await completed(page)
        await page.locator('#ta').evaluate((field: HTMLTextAreaElement) => { field.value = 'EDITED hello world after'; field.setSelectionRange(7, 18) })
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(`EDITED ${RESULT} after`)
        expect(server.requests).toHaveLength(1)
    })

    test('drops the caret of a removed field and keeps the result available for copying', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await openControlCard(page)
        await completed(page)
        await expect(write(page)).toBeEnabled()
        await page.locator('#ta').evaluate((field) => { field.replaceWith(field.cloneNode(true)) })
        await expect(write(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(ORIGINAL)
        await expect(card(page).locator('.ai-card__text')).toHaveText(RESULT)
        await expect(card(page).getByRole('button', { name: 'Copy', exact: true })).toBeEnabled()
    })

    test('keeps truncated and dictionary results out of the editing path', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-limit' })
        const page = await openFixturePage('editing')
        await openControlCard(page)
        await completed(page)
        await expect(write(page)).toBeDisabled()
        await page.keyboard.press('Escape')
        await configureProvider({ apiKey: 'sk-word' })
        await selectControlText(page, '#ta', 7, 12)
        await trigger(page).click()
        await completed(page)
        await expect(card(page).locator('.ai-card__tag')).toHaveText('Dictionary')
        await expect(write(page)).toBeDisabled()
        await chooseQuickAction(card(page), 'polish')
        await completed(page)
        await expect(card(page).locator('.ai-card__tag')).toHaveCount(0)
        await expect(write(page)).toBeEnabled()
        await expect(page.locator('#ta')).toHaveValue(ORIGINAL)
    })

    test('inserts a page translation at the caret of a field clicked afterwards, keeping the unpinned card open', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        // Page text beside the fields, so the card opens next to them rather than over them.
        await page.evaluate(() => {
            const text = document.createElement('p')
            text.id = 'aside'
            text.textContent = 'A sentence on the page.'
            text.style.cssText = 'position:absolute;left:640px;top:24px;margin:0'
            document.body.append(text)
        })
        await selectElementText(page, '#aside')
        await trigger(page).click()
        await completed(page)
        await expect(write(page)).toHaveCount(0)
        await page.locator('#in').click()
        await page.keyboard.press('End')
        await expect(card(page)).toBeVisible()
        await expect(write(page)).toBeEnabled()
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#in')).toHaveValue(ORIGINAL + RESULT)
        expect(await page.locator('#in').evaluate((field: HTMLInputElement) => ({ start: field.selectionStart, focused: document.activeElement === field }))).toEqual({ start: (ORIGINAL + RESULT).length, focused: true })
        await expect(page.locator('#ta')).toHaveValue(ORIGINAL)
    })

    test('replaces whatever the user selects in another field before writing', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await openControlCard(page, '#in')
        await completed(page)
        await page.locator('#ta').click()
        await page.keyboard.press('End')
        for (let index = 0; index < 5; index += 1) await page.keyboard.press('Shift+ArrowLeft') // 'after'
        await expect(card(page)).toBeVisible()
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(`Before hello world ${RESULT}`)
        await expect(page.locator('#in')).toHaveValue(ORIGINAL)
    })

    test('hides the write button once the caret leaves for plain page text', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await openControlCard(page)
        await completed(page)
        await card(page).getByRole('button', { name: 'Pin card', exact: true }).click()
        await expect(write(page)).toBeEnabled()
        await page.locator('h1').click()
        await expect(card(page)).toBeVisible()
        await expect(write(page)).toHaveCount(0)
        await page.locator('#ta').click()
        await expect(write(page)).toBeEnabled()
    })

    test('replaces a contenteditable selection across formatting and paragraphs, undone by one Ctrl+Z', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        const editor = await mountEditor(page)
        await editor.locator('strong').click({ position: { x: 2, y: 8 } })
        await page.keyboard.press('Shift+ArrowDown')
        const expected = await editor.evaluate((root, result) => {
            const range = getSelection()!.getRangeAt(0)
            const before = document.createRange()
            before.setStart(root, 0)
            before.setEnd(range.startContainer, range.startOffset)
            const prefix = before.toString(), selected = range.toString()
            return { selected: getSelection()!.toString(), text: prefix + result + root.textContent.slice(prefix.length + selected.length) }
        }, RESULT)
        expect(expected.selected).toContain('\n')
        expect(expected.selected).toContain('morning')
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await completed(page)
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        await expect.poll(() => editor.evaluate(root => root.textContent)).toBe(expected.text)
        await expect(editor.locator('p')).toHaveCount(1)
        await page.keyboard.press('Control+z')
        await expect.poll(() => editor.evaluate(root => root.innerHTML)).toBe(EDITOR)
    })

    test('writes a multi-line result into a contenteditable caret as separate lines', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await openFixturePage('editing')
        const editor = await mountEditor(page)
        await selectElementText(page, 'h1')
        await trigger(page).click()
        await completed(page)
        await editor.locator('p').last().click()
        await page.keyboard.press('End')
        await expect(write(page)).toBeEnabled()
        await write(page).click()
        await expect(card(page)).toHaveCount(0)
        const lines = await editor.evaluate(root => (root as HTMLElement).innerText.split('\n').filter(Boolean))
        expect(lines.slice(0, 3)).toEqual(['Before Good morning after', 'Second line here# Title', 'Some **bold** text.'])
        expect(lines).toContain('- one')
        await page.keyboard.press('Control+z')
        await expect.poll(() => editor.evaluate(root => root.innerHTML)).toBe(EDITOR)
    })

    test('closes the control card immediately when input-controls policy is disabled', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await openControlCard(page)
        await completed(page)
        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await options.evaluate(async () => {
            const stored = await chrome.storage.local.get('settings')
            const settings = stored.settings as { selection: { inputControls: boolean; autoOpen: boolean } }
            await chrome.storage.local.set({ settings: { ...settings, selection: { ...settings.selection, inputControls: false } } })
        })
        // Existing control cards close and lose their targets as soon as this policy is applied.
        await expect(card(page)).toHaveCount(0)
        await expect(trigger(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(ORIGINAL)
    })

    test('supports Chinese dark narrow layouts and keyboard writing', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'zh-CN', theme: 'dark' })
        const page = await openFixturePage('editing')
        await resizeViewport(page, { width: 320, height: 760 })
        await openControlCard(page)
        await chooseQuickAction(card(page), 'polish')
        await completed(page)
        const button = card(page).getByRole('button', { name: '写入光标处', exact: true })
        await expect(button).toBeEnabled()
        await expect(button).toHaveAttribute('title', '写入光标处')
        await expect(page.locator('limid-quick-ui')).toHaveAttribute('data-theme', 'dark')
        expect(await card(page).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
        await button.focus()
        await page.screenshot({ path: test.info().outputPath('writeback-dark-320.png'), fullPage: true })
        await page.keyboard.press('Enter')
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(`Before ${RESULT} after`)
    })
})
