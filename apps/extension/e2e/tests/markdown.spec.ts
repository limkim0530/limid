import { openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger, retryTranslation } from '../fixtures/extension'
import { MARKDOWN_TEXT } from '../fixtures/fixture-server'

/**
 * Safe Markdown rendering in both result areas and the output-limit hint.
 * `sk-markdown` streams headings, lists, a fence, a table, raw HTML, a
 * javascript: link, an https: link and an image.
 */

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    return page
}

async function translate(page: Page): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill('A sentence to translate.')
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
}

async function expectSafeMarkdown(root: ReturnType<Page['locator']>): Promise<void> {
    await expect(root.locator('.ai-markdown')).toHaveCount(1)
    await expect(root.locator('strong')).toHaveText('bold')
    await expect(root.locator('pre code')).toHaveText('const a = 1')
    await expect(root.locator('pre code')).toHaveAttribute('data-lang', 'js')
    await expect(root.locator('table td')).toHaveCount(2)
    await expect(root.locator('li')).toHaveCount(2)
    await expect(root.locator('[role="heading"][aria-level="1"]')).toHaveText('Title')
    await expect(root.locator('script')).toHaveCount(0)
    await expect(root.locator('img')).toHaveCount(0)
    // The https link and the image-as-link; the javascript: link is plain text.
    const anchors = root.locator('a')
    await expect(anchors).toHaveCount(2)
    await expect(anchors.nth(0)).toHaveAttribute('href', 'https://example.com/')
    await expect(anchors.nth(1)).toHaveAttribute('href', 'https://example.com/a.png')
    for (const index of [0, 1]) {
        await expect(anchors.nth(index)).toHaveAttribute('rel', /noopener/)
        await expect(anchors.nth(index)).toHaveAttribute('target', '_blank')
    }
    await expect(root.locator('a[href^="javascript"]')).toHaveCount(0)
    await expect(root).toContainText('<script>alert(1)</script>')
    await expect(root).toContainText('<img src=x onerror=alert(1)>')
    await expect(root).toContainText('bad')
}

test.describe('Markdown rendering', () => {
    test('the side panel renders Markdown safely and Copy still yields the raw text', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        const result = page.locator('.translation-result')
        await expectSafeMarkdown(result)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await page.getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        const clipboard = await page.evaluate(async () => {
            try { return await navigator.clipboard.readText() } catch { return undefined }
        })
        if (clipboard !== undefined) expect(clipboard).toBe(MARKDOWN_TEXT)
    })

    test('the Quick UI renders the same Markdown safely and reports no JavaScript execution', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await openFixturePage()
        const dialogs: string[] = []
        page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss() })
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expectSafeMarkdown(card(page).locator('.ai-card__text'))
        expect(dialogs).toEqual([])
        await card(page).getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
    })

    test('turning the rendering switch off shows raw text in an already-open workspace', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('.translation-result strong')).toHaveCount(1)
        const options = await openSettings(context, extensionId)
        await openGeneralGroup(options, 'translation')
        await options.getByRole('checkbox', { name: 'Render Markdown in results' }).uncheck()
        const save = options.getByRole('button', { name: 'Save changes', exact: true })
        await save.click()
        await expect(save).toBeDisabled()
        await expect(page.locator('.translation-result strong')).toHaveCount(0)
        await expect(page.locator('.translation-result .plain')).toContainText('**bold**')
        await expect(page.locator('.translation-result')).toContainText('<script>')
        await options.getByRole('checkbox', { name: 'Render Markdown in results' }).check()
        await save.click()
        await expect(save).toBeDisabled()
        await expect(page.locator('.translation-result strong')).toHaveCount(1)
    })

    test('an output-limit stop shows the hint in both surfaces and Retry still works', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-limit' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await expect(page.locator('.truncated-hint')).toContainText('output limit')
        await expect(page.locator('.truncated-hint').getByRole('button', { name: 'Open settings' })).toBeVisible()
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        expect(server.requests).toHaveLength(2)

        const fixture = await openFixturePage()
        await selectElementText(fixture, '#para')
        await trigger(fixture).click()
        await expect(card(fixture)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(fixture).locator('.ai-card__reading').getByRole('status')).toContainText("Stopped at the model's output limit")
    })
})
