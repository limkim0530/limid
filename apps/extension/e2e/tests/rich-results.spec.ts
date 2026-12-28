import { openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { RICH_TEXT } from '../fixtures/fixture-server'

async function workspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function translate(page: Page): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill('Explain these formulas and code examples.')
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
}

async function richResult(result: Locator): Promise<void> {
    await expect(result.locator('math')).toHaveCount(4)
    await expect(result.locator('math[display="block"]')).toHaveCount(2)
    await expect(result.locator('mfrac')).toHaveCount(1)
    await expect(result.locator('mtable')).toHaveCount(1)
    await expect(result.locator('code[data-lang="ts"] .hljs-keyword')).toContainText(['const'])
    await expect(result.locator('code[data-lang="html"] span').first()).toBeVisible()
    await expect(result.locator('code[data-lang="html"]')).toContainText('<script>alert(1)</script>')
    await expect(result.locator('code[data-lang="unknown"]')).toHaveText('const unknown = "$x$"')
    await expect(result.locator('code[data-lang="unknown"] span')).toHaveCount(0)
    await expect(result.locator('code[data-lang="mermaid"]')).toHaveText('graph TD; A-->B')
    await expect(result.locator('script, img, a[href], [onclick], [onerror]')).toHaveCount(0)
    await expect(result).toContainText('Prices $10 and $20.')
    await expect(result).toContainText('<span>$html$</span>')
    await expect(result).toContainText('$\\frac{1}{$')
    await expect(result).toContainText('$\\href{javascript:alert(1)}{click}$')
    await expect(result).toContainText('Incomplete $x + y')
}

test.describe('optional result rendering', () => {
    test('the side panel loads only after completion, renders safe MathML and code, and copies raw text', async ({ context, extensionId, configureProvider, server }) => {
        await configureProvider({ apiKey: 'sk-rich' })
        const page = await workspace(context, extensionId)
        const scripts: string[] = []
        page.on('request', (request) => { if (/(math|code)-renderer\.js$/.test(request.url())) scripts.push(request.url()) })
        expect(scripts).toEqual([])
        const release = server.holdNextStream()
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming')
        await expect(page.locator('.translation-result')).toContainText('$E=mc^2$')
        expect(scripts).toEqual([])
        release()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const result = page.locator('.translation-result')
        await richResult(result)
        expect(scripts.filter((url) => url.endsWith('/math-renderer.js'))).toHaveLength(1)
        expect(scripts.filter((url) => url.endsWith('/code-renderer.js'))).toHaveLength(1)
        await page.getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await page.screenshot({ path: 'test-results/rich-panel-light.png', fullPage: true })
        const input = page.getByRole('textbox', { name: 'Original' })
        await input.fill('')
        await input.press('ControlOrMeta+V')
        await expect(input).toHaveValue(RICH_TEXT)
    })

    test('Quick UI renders inside Shadow DOM, reuses scripts on reopen, and fits 320px in Chinese dark mode', async ({ context, extensionId, configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-rich', theme: 'dark', language: 'zh-CN' })
        const page = await openFixturePage('big-rem')
        await page.setViewportSize({ width: 320, height: 850 })
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await richResult(card(page).locator('.ai-card__text'))
        const overflow = await card(page).evaluate((node) => node.scrollWidth > node.clientWidth + 1)
        expect(overflow).toBe(false)
        const keyword = card(page).locator('code[data-lang="ts"] .hljs-keyword').first()
        await expect(keyword).toHaveCSS('color', 'rgb(210, 168, 255)')
        await page.screenshot({ path: 'test-results/rich-quick-dark-320.png', fullPage: true })
        await card(page).getByRole('button', { name: '复制', exact: true }).click()
        await expect(card(page).getByRole('button', { name: '已复制', exact: true })).toBeVisible()
        await card(page).locator('.ai-card__header').getByRole('button', { name: '关闭', exact: true }).click()
        await expect(card(page)).toHaveCount(0)
        await page.evaluate(() => window.getSelection()?.removeAllRanges())
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await richResult(card(page).locator('.ai-card__text'))
        expect(errors).toEqual([])

        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(options, 'translation')
        await options.getByRole('checkbox', { name: '以 Markdown 渲染结果' }).uncheck()
        await options.getByRole('button', { name: '保存更改', exact: true }).click()
        await expect(card(page).locator('math, [data-enhanced]')).toHaveCount(0)
        await expect(card(page).locator('.plain')).toHaveText(RICH_TEXT)
    })

    for (const scenario of ['math', 'code'] as const) {
        test(`a ${scenario}-only result does not load the other renderer`, async ({ configureProvider, context, extensionId }) => {
            await configureProvider({ apiKey: `sk-rich-${scenario}` })
            const page = await workspace(context, extensionId)
            const scripts: string[] = []
            page.on('request', (request) => { if (/(math|code)-renderer\.js$/.test(request.url())) scripts.push(request.url()) })
            await translate(page)
            await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
            await expect(page.locator(`[data-enhanced="${scenario}"]`).first()).toBeVisible()
            expect(scripts).toHaveLength(1)
            expect(scripts[0]).toContain(`/${scenario}-renderer.js`)
        })
    }

    test('turning Markdown off and on updates an already rendered panel without changing the raw result', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-rich' })
        const page = await workspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await richResult(page.locator('.translation-result'))
        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(options, 'translation')
        const markdown = options.getByRole('checkbox', { name: 'Render Markdown in results' })
        const save = options.getByRole('button', { name: 'Save changes', exact: true })
        await markdown.uncheck()
        await save.click()
        await expect(save).toBeDisabled()
        await expect(page.locator('.translation-result .plain')).toHaveText(RICH_TEXT)
        await expect(page.locator('.translation-result math')).toHaveCount(0)
        await markdown.check()
        await save.click()
        await expect(save).toBeDisabled()
        await richResult(page.locator('.translation-result'))
    })
})
