import type { Settings } from '@limid/contracts'
import { commonMessages } from '../../src/i18n/messages/common'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import { workerTimerClock } from '../fixtures/timer-clock'

/**
 * A wait time per model. Chrome never stops a worker that Playwright is attached to, so the keepalive itself
 * is measured outside this suite.
 */
test('a model waits as long as Settings says, and other models keep the default', async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-ok', model: 'fast-model', language: 'en' })
    const options = await context.newPage()
    await options.goto(`chrome-extension://${extensionId}/options.html`)
    await chooseSettingsDestination(options, 'providers')
    const wait = options.getByRole('combobox', { name: 'Response wait time', exact: true })
    const save = options.getByRole('button', { name: 'Save changes', exact: true })
    await expect(wait).toHaveText('60 seconds (default)')
    await options.getByRole('button', { name: 'Add model', exact: true }).click()
    await options.getByLabel('Model ID', { exact: true }).fill('slow-model')
    expect(await pageSelectOptions(wait)).toEqual(['60 seconds (default)', '2 minutes', '5 minutes'])
    await choosePageSelect(wait, { label: '2 minutes' })
    await options.getByRole('button', { name: 'Set as default: slow-model', exact: true }).click()
    await save.click()
    await expect(save).toBeDisabled()
    const stored = await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
    expect(stored.providers[0]!.models.map(({ id, idleTimeoutSeconds }) => [id, idleTimeoutSeconds])).toEqual([['fast-model', undefined], ['slow-model', 120]])

    const page = await openFixturePage()
    const clock = await workerTimerClock(serviceWorker, [60_000, 120_000, 600_000])
    const release = server.holdNextStream('before-response')
    await selectElementText(page, '#para')
    await trigger(page).click()
    await expect.poll(() => server.requests.length).toBe(1)
    await clock.runFor(119_999)
    await expect(card(page).getByRole('alert')).toHaveCount(0)
    expect(server.requests[0]?.aborted).toBe(false)
    await clock.runFor(1)
    await expect(card(page).getByRole('alert')).toContainText(commonMessages.en['error.reason.timeout-idle'])
    await expect.poll(() => server.requests[0]?.aborted).toBe(true)
    release()

    await options.bringToFront()
    await options.getByRole('button', { name: 'Set as default: fast-model', exact: true }).click()
    await expect(wait).toHaveText('60 seconds (default)')
    await save.click()
    await expect(save).toBeDisabled()
    await page.bringToFront()
    const releaseFast = server.holdNextStream('before-response')
    await card(page).getByRole('button', { name: 'Retry', exact: true }).click()
    await expect.poll(() => server.requests.length).toBe(2)
    await clock.runFor(59_999)
    await expect(card(page).getByRole('alert')).toHaveCount(0)
    await clock.runFor(1)
    await expect(card(page).getByRole('alert')).toBeVisible()
    releaseFast()
    await clock.dispose()
})
