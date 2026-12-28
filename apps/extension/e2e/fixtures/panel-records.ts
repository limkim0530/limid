import { expect, type Locator } from '@playwright/test'

export async function showRecordDetails(row: Locator): Promise<Locator> {
    const disclosure = row.locator('button.record-disclosure')
    await expect(disclosure).toBeVisible()
    if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click()
    return row.locator('.record-details')
}

export async function restoreSavedRecord(row: Locator): Promise<void> {
    const detail = await showRecordDetails(row)
    await detail.getByRole('button', { name: /^(Open in workspace|在工作台打开)$/ }).click()
    await expect(row.page().locator('main')).toHaveAttribute('data-view', 'workspace')
    await expect(row.page().locator('.record-restore')).toHaveCount(0)
}

export async function deleteSavedRecord(row: Locator): Promise<void> {
    const detail = await showRecordDetails(row)
    await detail.getByRole('button', { name: /^(Delete|删除)$/ }).click()
}
