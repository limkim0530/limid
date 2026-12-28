import { choosePageSelect, pageSelectValue } from './page-controls'
import type { Locator, Page } from '@playwright/test'
import { settingsDestinationLabel, type SettingsDestination } from '../../src/features/settings/general-groups'
import { optionsMessages } from '../../src/i18n/messages/options'
import { expect } from './extension'
type NavigationLabel = 'nav.choose' | 'nav.label' | ReturnType<typeof settingsDestinationLabel>
const labelPattern = (key: NavigationLabel): RegExp => {
    const escaped = (['en', 'zh-CN'] as const).map(locale => optionsMessages[locale][key].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    return new RegExp('^(?:' + escaped.join('|') + ')$')
}

/** Navigate only. No implicit editing, Save, permission, runtime message or storage write. */
export async function chooseSettingsDestination(page: Page, destination: SettingsDestination): Promise<void> {
    await expect(page.locator('.settings-navigation')).toBeVisible()
    const picker = page.getByRole('combobox', { name: labelPattern('nav.choose'), exact: true })
    if (await picker.isVisible()) {
        if (await pageSelectValue(picker) !== destination) await choosePageSelect(picker, destination)
    } else {
        const navigation = page.getByRole('navigation', { name: labelPattern('nav.label'), exact: true })
        const button = navigation.locator(`button[data-settings-destination="${destination}"]`)
        if (await button.getAttribute('aria-current') !== 'page') await button.click()
    }
    await expect(page.getByRole('heading', { name: labelPattern(settingsDestinationLabel(destination)), level: 2, exact: true })).toBeVisible()
    await expect(page.locator(`[data-settings-panel="${destination}"]`)).toBeVisible()
}

export { chooseSettingsDestination as chooseGeneralGroup, chooseSettingsDestination as openGeneralGroup }

/** Operate the real radio; the browser performs change, focus and group selection. */
export async function chooseSettingsRadio(root: Page | Locator, name: string | RegExp, value: string): Promise<void> {
    await root.getByRole('radiogroup', { name, exact: true }).locator(`input[type="radio"][value="${value}"]`).check()
}
