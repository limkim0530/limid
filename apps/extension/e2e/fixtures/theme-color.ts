import type { Locator, Page } from '@playwright/test'
import type { THEME_PRESETS } from '../../src/features/appearance/theme-presets'
import { expect } from './extension'

export type ThemePreset = typeof THEME_PRESETS[number]['id']
export const themeColorTrigger = (page: Page): Locator => page.locator('#settings-theme-color')
export const themeColorPopover = (page: Page): Locator => page.locator('.theme-color-popover')

/** Opens the real popover, edits in it and closes it with Escape. Nothing is saved. */
export async function editThemeColor(page: Page, edit: (popover: Locator) => Promise<void>): Promise<void> {
    const popover = themeColorPopover(page)
    await themeColorTrigger(page).click()
    await expect(popover).toBeVisible()
    await edit(popover)
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
}
export const chooseThemePart = (popover: Locator, part: 'accent' | 'tint'): Promise<void> => popover.locator(`input[name="theme-color-part"][value="${part}"]`).check()
export const setAccentColor = (page: Page, value: string): Promise<void> => editThemeColor(page, async popover => {
    await chooseThemePart(popover, 'accent')
    await popover.locator('.color-code input').fill(value)
})
export const chooseThemePreset = (page: Page, id: ThemePreset): Promise<void> => editThemeColor(page, popover => popover.locator(`input[name="theme-preset"][value="${id}"]`).check())

/** The two colors the closed control shows. */
export async function themeColorDot(page: Page): Promise<{ accent: string; tint: string }> {
    const [accent, tint] = (await themeColorTrigger(page).locator('.color-dot').evaluate(dot => getComputedStyle(dot).backgroundImage)).match(/rgba?\([^)]+\)/g) ?? []
    if (!accent || !tint) throw new Error('The theme color dot does not show two colors')
    return { accent, tint }
}
