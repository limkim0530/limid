import type { Page, Request, Route } from '@playwright/test'
import { historyResponseSchema, managementResponseSchema, vocabularyResponseSchema } from '@limid/contracts'
import { expect, test } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { pageSelectOptions } from '../fixtures/page-controls'

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}

/** Only this page's first catalog GET is held; normal retries reach the fixture server. */
async function holdFirstDownload(page: Page, url: string) {
    const started = deferred<Request>(), release = deferred<true>()
    let first = true
    let disposed = false
    let finished: Promise<void> | undefined
    const handler = (route: Route): Promise<void> => {
        if (!first) return route.continue()
        first = false
        const request = route.request()
        started.resolve(request)
        finished = (async () => {
            await release.promise
            try { await route.continue() } catch (reason) { if (!request.failure()) throw reason }
        })()
        return finished
    }
    await page.route(url, handler)
    return {
        started: started.promise,
        async dispose() {
            if (disposed) return
            disposed = true
            release.resolve(true)
            await finished
            await page.unroute(url, handler)
        },
    }
}

async function persisted(page: Page) {
    const replies = await page.evaluate(async () => {
        const replies: unknown[] = await Promise.all([
            chrome.runtime.sendMessage({ version: 1, type: 'management.catalog.get' }),
            chrome.runtime.sendMessage({ version: 1, type: 'management.settings.get' }),
            chrome.runtime.sendMessage({ version: 1, type: 'history.stats' }),
            chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.stats' }),
        ])
        return replies
    })
    const catalog = managementResponseSchema.parse(replies[0]), settings = managementResponseSchema.parse(replies[1])
    const history = historyResponseSchema.parse(replies[2]), vocabulary = vocabularyResponseSchema.parse(replies[3])
    if (catalog.type !== 'management.catalog' || settings.type !== 'management.settings' || history.type !== 'history.stats' || vocabulary.type !== 'vocabulary.stats') throw new Error('Unexpected persisted-state response')
    return { catalog, settings, history, vocabulary }
}
const card = (page: Page) => page.getByRole('region', { name: 'Model catalog' })
const refresh = (page: Page) => card(page).getByRole('button', { name: 'Refresh', exact: true })

test.describe('catalog ownership in the actual Options page', () => {
    test('leaving and returning cancels the held download; only an explicit new refresh changes the cache', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', model: 'glm-e2e', theme: 'light', language: 'en' })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await expect(refresh(page)).toBeEnabled()
        const before = await persisted(page)
        const url = server.baseUrl + '/models-dev/api.json'
        const requests: Request[] = []
        page.on('request', request => { if (request.url() === url) requests.push(request) })
        const held = await holdFirstDownload(page, url)
        try {
            const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url() === url })
            await refresh(page).click()
            const download = await held.started
            await expect(card(page).getByRole('button', { name: 'Refreshing…', exact: true })).toBeDisabled()
            await chooseSettingsDestination(page, 'actions')
            expect(await cancelled).toBe(download)
            expect(download.failure()?.errorText).toContain('ERR_ABORTED')
            await chooseSettingsDestination(page, 'providers')
            await expect(refresh(page)).toBeEnabled()
            await expect(card(page).getByRole('status')).toHaveCount(0)
            await expect(card(page).getByRole('alert')).toHaveCount(0)
            expect(await persisted(page)).toEqual(before)
            expect(requests).toHaveLength(1)
            await held.dispose()

            await refresh(page).click()
            await expect(card(page).getByRole('status')).toHaveText('Catalog updated.')
            await expect(page.locator('details.capability-editor summary')).toHaveText(/Remote catalog/)
            expect(await pageSelectOptions(page.getByLabel('Reasoning', { exact: true }))).toEqual(['Provider default', 'low', 'high', 'max'])
            const after = await persisted(page)
            expect(after.catalog.payload).toMatchObject({ source: 'models.dev', etag: '"e2e-catalog-1"' })
            expect(after.settings).toEqual(before.settings)
            expect(after.history).toEqual(before.history)
            expect(after.vocabulary).toEqual(before.vocabulary)
            expect(requests).toHaveLength(2)
            expect(server.requests).toHaveLength(0)
        } finally { await held.dispose() }
    })

    test('saving an edited setting cancels the held download and preserves the actual Save outcome', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', model: 'glm-e2e', theme: 'light', language: 'en' })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await expect(refresh(page)).toBeEnabled()
        const before = await persisted(page)
        await page.locator('#provider-name').fill('Saved while the catalog was downloading')
        const url = server.baseUrl + '/models-dev/api.json'
        const requests: Request[] = []
        page.on('request', request => { if (request.url() === url) requests.push(request) })
        const held = await holdFirstDownload(page, url)
        try {
            const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url() === url })
            await refresh(page).click()
            const download = await held.started
            await page.getByRole('button', { name: 'Save changes', exact: true }).click()
            expect(await cancelled).toBe(download)
            expect(download.failure()?.errorText).toContain('ERR_ABORTED')
            await expect(page.locator('.save-state')).toHaveText('Saved')
            await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
            await expect(refresh(page)).toBeEnabled()
            await expect(card(page).getByRole('status')).toHaveCount(0)
            await expect(card(page).getByRole('alert')).toHaveCount(0)
            const saved = await persisted(page)
            expect(saved.catalog).toEqual(before.catalog)
            expect(saved.settings.payload).toEqual({ ...before.settings.payload,
                revision: before.settings.payload.revision + 1,
                providers: [{ ...before.settings.payload.providers[0], name: 'Saved while the catalog was downloading' }],
            })
            expect(saved.history).toEqual(before.history)
            expect(saved.vocabulary).toEqual(before.vocabulary)
            expect(requests).toHaveLength(1)
            await held.dispose()

            await refresh(page).click()
            await expect(card(page).getByRole('status')).toHaveText('Catalog updated.')
            expect((await persisted(page)).settings).toEqual(saved.settings)
            expect(requests).toHaveLength(2)
            expect(server.requests).toHaveLength(0)
        } finally { await held.dispose() }
    })
})
