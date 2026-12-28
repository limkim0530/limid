import { card, expect, resizeViewport, selectControlText, selectElementText, test, trigger } from '../fixtures/extension'

const variants = [
    { locale: 'en', theme: 'light', fontSize: 'default', density: 'comfortable' },
    { locale: 'zh-CN', theme: 'dark', fontSize: 'large', density: 'compact' },
] as const

for (const surface of ['standard', 'compact', 'input'] as const) for (const variant of variants) {
    test(`short result uses its content height in ${surface} ${variant.locale} ${variant.fontSize}`, async ({ configureProvider, openFixturePage, server }, info) => {
        await configureProvider({
            apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, density: variant.density,
            quickCard: { layout: surface === 'standard' ? 'standard' : 'compact' },
        })
        const page = await openFixturePage()
        await resizeViewport(page, { width: 420, height: 540 })
        if (surface === 'input') await selectControlText(page, '#ta', 0, (await page.locator('#ta').inputValue()).length)
        else await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page)).toHaveAttribute('data-layout', surface === 'compact' ? 'compact' : 'standard')
        await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')

        const geometry = await card(page).locator('.ai-card__reading').evaluate(node => {
            const result = node.querySelector<HTMLElement>('.ai-card__result')!
            const style = getComputedStyle(node)
            const reading = node.getBoundingClientRect(), text = result.getBoundingClientRect()
            return { readingHeight: reading.height, resultHeight: text.height,
                padding: parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd),
                trailingSpace: reading.bottom - text.bottom - parseFloat(style.paddingBlockEnd) }
        })
        const direction = variant.locale === 'en' ? 'Auto-detect → Simplified Chinese' : '自动检测 → 简体中文'
        await expect(card(page).locator('.ai-card__handle')).toHaveAttribute('title', direction)
        await expect(card(page).locator('.ai-card__header .result-language')).toHaveAttribute('data-target-language', 'zh-Hans')
        if (surface !== 'compact') await expect(card(page).locator('.ai-card__header .result-language')).toBeVisible()
        expect(geometry.resultHeight).toBeGreaterThan(0)
        expect(Math.abs(geometry.readingHeight - geometry.resultHeight - geometry.padding)).toBeLessThanOrEqual(1)
        expect(Math.abs(geometry.trailingSpace)).toBeLessThanOrEqual(1)
        expect(server.requests).toHaveLength(1)
        await info.attach('short-result-geometry', { body: JSON.stringify(geometry), contentType: 'application/json' })
        await page.screenshot({ path: info.outputPath('short-result.png') })
    })
}
