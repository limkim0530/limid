import type { Locator } from '@playwright/test'
import { expect } from './extension'

export async function pageSelectValue(control: Locator): Promise<string> {
    const value = await control.getAttribute('data-value')
    if (value === null) throw new Error('Not a PageSelect trigger')
    return value
}

/** Use the visible trigger and item; never write Radix state or its hidden native select. */
export async function choosePageSelect(control: Locator, choice: string | { value?: string; label?: string }): Promise<void> {
    if (await control.getAttribute('aria-expanded') !== 'true') await control.click()
    const menu = control.page().getByRole('listbox')
    await expect(menu).toBeVisible()
    const options = menu.getByRole('option')
    const value = typeof choice === 'string' ? choice : choice.value
    if (value !== undefined) {
        const values = await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-value')))
        const index = values.indexOf(value)
        if (index < 0) throw new Error('Missing visible PageSelect value: ' + value)
        const option = options.nth(index)
        if (typeof choice !== 'string' && choice.label !== undefined) await expect(option).toHaveText(choice.label)
        await option.click()
    } else if (typeof choice !== 'string' && choice.label !== undefined) {
        await menu.getByRole('option', { name: choice.label, exact: true }).click()
    } else throw new Error('A PageSelect choice needs its value or label')
    await expect(menu).toBeHidden()
}

export async function pageSelectChoices(control: Locator): Promise<{ value: string; label: string }[]> {
    if (await control.getAttribute('aria-expanded') !== 'true') await control.click()
    const menu = control.page().getByRole('listbox')
    await expect(menu).toBeVisible()
    const choices = await menu.getByRole('option').evaluateAll(nodes => nodes.map(node => ({ value: node.getAttribute('data-value') ?? '', label: node.textContent ?? '' })))
    await control.page().keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(control).toBeFocused()
    return choices
}

/** Inspect the actual open menu, then cancel without changing the business value. */
export async function pageSelectOptions(control: Locator): Promise<string[]> {
    return (await pageSelectChoices(control)).map(choice => choice.label)
}

export async function chooseBackupFile(input: Locator, files: Parameters<Locator['setInputFiles']>[0]): Promise<void> {
    const chooser = input.page().waitForEvent('filechooser')
    await input.locator('..').getByRole('button').click()
    await (await chooser).setFiles(files)
}
