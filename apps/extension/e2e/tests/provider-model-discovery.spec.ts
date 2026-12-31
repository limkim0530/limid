import { choosePageSelect } from '../fixtures/page-controls'
import type { ProviderDialectId, ProviderProtocol, Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test as base } from '../fixtures/extension'
import { workerTimerClock } from '../fixtures/timer-clock'
import {
    MODELS_FIXTURE_CURSOR, MODELS_FIXTURE_IDS, MODELS_FIXTURE_KEY, MODELS_FIXTURE_LONG_ID, MODELS_FIXTURE_PROXY_IDS,
    startProviderModelsFixtureServer, type ModelsFixtureScenario, type ProviderModelsFixtureServer,
} from '../fixtures/provider-models-server'

const test = base.extend<{ modelsServer: ProviderModelsFixtureServer }>({
    // eslint-disable-next-line no-empty-pattern -- The independent list fixture needs no other test fixture.
    modelsServer: async ({}, use) => {
        const server = await startProviderModelsFixtureServer()
        try { await use(server) } finally { await server.close() }
    },
})
const output = resolve('.output/e2e/provider-model-discovery')
mkdirSync(output, { recursive: true })
test.afterEach(({ modelsServer }, testInfo) => {
    writeFileSync(resolve(output, testInfo.title.replace(/[^a-zA-Z0-9-]/g, '_') + '.json'), JSON.stringify({
        title: testInfo.title, status: testInfo.status, requests: modelsServer.requests, translationRequests: modelsServer.translationRequests,
        source: 'Controlled E2E build with resident site access; no runtime origin grant exists.',
    }, null, 2) + '\n')
})

async function options(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    return page
}
async function newProvider(page: Page, server: ProviderModelsFixtureServer, protocol: ProviderProtocol = 'openai-chat', dialect: ProviderDialectId = 'custom', scenario: ModelsFixtureScenario = 'small'): Promise<void> {
    await page.getByRole('button', { name: 'Add provider', exact: true }).click()
    await page.getByLabel('Provider name', { exact: true }).fill('Discovered provider')
    await choosePageSelect(page.getByRole('combobox', { name: 'Protocol', exact: true }), protocol)
    await choosePageSelect(page.getByRole('combobox', { name: 'Endpoint', exact: true }), dialect)
    await page.getByLabel('Base URL', { exact: true }).fill(server.connectionBase(protocol, dialect, scenario))
    await page.getByLabel(/^API key/).fill(MODELS_FIXTURE_KEY)
}
const discover = (page: Page) => page.getByRole('button', { name: 'Discover models', exact: true }).click()
const selectModel = (page: Page, id: string) => page.locator('.model-discovery-item').filter({ has: page.locator('.model-discovery-id', { hasText: new RegExp('^' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }) }).getByRole('checkbox')
async function saved(page: Page): Promise<Settings | undefined> {
    return page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings | undefined)
}
async function snapshot(page: Page): Promise<unknown> {
    const { session: { diagnostics = [], ...session }, ...rest } = await page.evaluate(async () => {
        const local = await chrome.storage.local.get(null), session = await chrome.storage.session.get(null)
        if (!(await indexedDB.databases()).some(db => db.name === 'limid')) return { local, session, history: [], vocabulary: [] }
        const request = indexedDB.open('limid', 3)
        request.onupgradeneeded = () => request.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Read transaction aborted')) })
            const rows = (name: string) => new Promise<unknown[]>((resolve, reject) => { const read = tx.objectStore(name).getAll(); read.onsuccess = () => resolve(read.result as unknown[]); read.onerror = () => reject(read.error ?? new Error('Read failed')) })
            const [history, vocabulary] = await Promise.all([rows('history'), rows('vocabulary')])
            await done
            return { local, session, history, vocabulary }
        } finally { db.close() }
    })
    // A failure is noted for the "About" page, but nothing the service answered, its address or the key.
    for (const secret of ['private-models-body', 'valid-before-bad-row', MODELS_FIXTURE_KEY, '127.0.0.1']) expect(JSON.stringify(diagnostics)).not.toContain(secret)
    return { ...rest, session }
}
async function save(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click(); await expect(button).toBeDisabled()
}

const cases: { protocol: ProviderProtocol; dialect: ProviderDialectId; headers: Record<string, string> }[] = []
for (const protocol of ['openai-chat', 'openai-responses'] as const) for (const dialect of ['standard', 'azure', 'custom'] as const) {
    cases.push({ protocol, dialect, headers: dialect === 'azure' ? { 'api-key': MODELS_FIXTURE_KEY } : { authorization: 'Bearer ' + MODELS_FIXTURE_KEY } })
}
for (const dialect of ['standard', 'custom', 'custom-bearer'] as const) cases.push({ protocol: 'anthropic-messages', dialect, headers: { ...(dialect === 'custom-bearer' ? { authorization: 'Bearer ' + MODELS_FIXTURE_KEY } : { 'x-api-key': MODELS_FIXTURE_KEY }), 'anthropic-version': '2023-06-01' } })
for (const dialect of ['standard', 'custom'] as const) cases.push({ protocol: 'gemini-generate-content', dialect, headers: { 'x-goog-api-key': MODELS_FIXTURE_KEY } })

for (const entry of cases) test(`${entry.protocol} ${entry.dialect}: unsaved draft GET and explicit Add then Save`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    const before = await snapshot(page)
    await newProvider(page, modelsServer, entry.protocol, entry.dialect)
    await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('')
    await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('3 model IDs returned')
    expect(modelsServer.requests).toHaveLength(1)
    const request = modelsServer.requests[0]!
    expect(request.method).toBe('GET'); expect(request.bodyBytes).toBe(0); expect(request.headers).toEqual(entry.headers)
    const url = new URL(request.url, modelsServer.baseUrl)
    const suffix = entry.protocol === 'anthropic-messages' ? '/v1/models' : entry.protocol === 'gemini-generate-content' ? '/v1beta/models' : entry.dialect === 'azure' ? '/openai/v1/models' : '/v1/models'
    expect(url.pathname.endsWith(suffix)).toBe(true)
    expect([...url.searchParams.keys()]).toEqual(entry.protocol === 'anthropic-messages' ? ['limit'] : entry.protocol === 'gemini-generate-content' ? ['pageSize'] : [])
    expect(modelsServer.translationRequests).toHaveLength(0)
    await expect(selectModel(page, 'discovered-a')).not.toBeChecked()
    await selectModel(page, 'discovered-b').check(); await selectModel(page, 'discovered-a').check()
    await page.getByRole('button', { name: 'Add selected models (2)', exact: true }).click()
    await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('discovered-a')
    await expect(page.getByLabel('Model ID', { exact: true })).toBeFocused()
    expect(await snapshot(page)).toEqual(before)
    await save(page)
    const value = await saved(page), provider = value?.providers[0]
    expect(provider?.protocol).toBe(entry.protocol); expect(provider?.dialect).toBe(entry.dialect)
    expect(provider?.models).toEqual(['discovered-a', 'discovered-b'].map(id => ({ id, generationPreferences: { reasoning: { mode: 'provider-default' } } })))
    expect(provider?.defaultModelId).toBe('discovered-a'); expect(provider?.models.some(model => model.id === 'existing')).toBe(false)
    await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    await page.reload(); await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('discovered-a')
    expect(modelsServer.requests).toHaveLength(1); expect(modelsServer.translationRequests).toHaveLength(0)
})

for (const protocol of ['anthropic-messages', 'gemini-generate-content'] as const) test(`${protocol}: two cursor pages preserve case and exact dedup`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, protocol, 'custom', 'paged'); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('4 model IDs returned')
    expect(await page.locator('.model-discovery-id').allTextContents()).toEqual(['page-first', 'Case', 'case', 'page-second'])
    expect(modelsServer.requests).toHaveLength(2)
    const [first, second] = modelsServer.requests.map(request => new URL(request.url, modelsServer.baseUrl))
    expect(second?.pathname).toBe(first?.pathname)
    expect(second?.searchParams.get(protocol === 'anthropic-messages' ? 'after_id' : 'pageToken')).toBe(MODELS_FIXTURE_CURSOR)
    expect(second?.searchParams.get(protocol === 'anthropic-messages' ? 'limit' : 'pageSize')).toBe('100')
    expect(modelsServer.translationRequests).toHaveLength(0)
})

for (const dialect of ['standard', 'custom'] as const) test(`the same bare/null Gemini list remains isolated for ${dialect}`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, 'gemini-generate-content', dialect, 'proxy')
    const before = await snapshot(page); await discover(page)
    if (dialect === 'custom') {
        await expect(page.locator('.model-discovery')).toContainText('6 model IDs returned')
        expect(await page.locator('.model-discovery-id').allTextContents()).toEqual(MODELS_FIXTURE_PROXY_IDS)
        await expect(selectModel(page, 'gemini-3.1-pro-preview')).not.toBeChecked()
        expect(await page.locator('.model-discovery-item input:checked').count()).toBe(0)
    } else {
        await expect(page.locator('.model-discovery')).toContainText('Could not get model IDs. You can try again or enter one manually.')
        await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    }
    expect(await snapshot(page)).toEqual(before)
    expect(modelsServer.requests).toHaveLength(1); expect(modelsServer.translationRequests).toHaveLength(0)
    expect(modelsServer.requests[0]?.headers).toEqual({ 'x-goog-api-key': MODELS_FIXTURE_KEY })
    expect(modelsServer.requests[0]?.bodyBytes).toBe(0)
})

test('mixed custom pages end at null, add only explicit IDs, and persist only on Save', async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, 'gemini-generate-content', 'custom', 'proxy-paged')
    const before = await snapshot(page); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('4 model IDs returned')
    expect(await page.locator('.model-discovery-id').allTextContents()).toEqual(['page-first', 'Case', 'case', 'page-second'])
    expect(modelsServer.requests).toHaveLength(2)
    const urls = modelsServer.requests.map(request => new URL(request.url, modelsServer.baseUrl))
    expect(urls[1]?.pathname).toBe(urls[0]?.pathname)
    expect([...urls[1]!.searchParams.entries()]).toEqual([['pageSize', '100'], ['pageToken', MODELS_FIXTURE_CURSOR]])
    await selectModel(page, 'page-second').check(); await selectModel(page, 'page-first').check()
    await page.getByRole('button', { name: 'Add selected models (2)', exact: true }).click()
    await expect(page.getByLabel('Model ID', { exact: true })).toBeFocused()
    await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('page-first')
    expect(await snapshot(page)).toEqual(before)
    await save(page)
    const provider = (await saved(page))?.providers[0]
    expect(provider?.models).toEqual(['page-first', 'page-second'].map(id => ({ id, generationPreferences: { reasoning: { mode: 'provider-default' } } })))
    expect(provider?.defaultModelId).toBe('page-first')
    await page.reload(); await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('page-first')
    await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    expect(modelsServer.requests).toHaveLength(2); expect(modelsServer.translationRequests).toHaveLength(0)
})

for (const scenario of ['proxy-later-invalid', 'proxy-error', 'proxy-path'] as const) test(`${scenario} fails atomically and preserves manual recovery`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, 'gemini-generate-content', 'custom', scenario)
    const before = await snapshot(page); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('Could not get model IDs. You can try again or enter one manually.')
    await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('private-models-body')
    expect(await snapshot(page)).toEqual(before)
    await page.getByLabel('Model ID', { exact: true }).fill('manual-after-error'); await save(page)
    expect((await saved(page))?.providers[0]?.models[0]?.id).toBe('manual-after-error')
    expect(modelsServer.requests).toHaveLength(scenario === 'proxy-later-invalid' ? 2 : 1)
    expect(modelsServer.translationRequests).toHaveLength(0)
})

for (const change of ['cancel', 'dialect-round-trip'] as const) test(`slow custom second page ${change} cannot restore retired results`, async ({ context, extensionId, modelsServer, serviceWorker }) => {
    const page = await options(context, extensionId)
    const clock = await workerTimerClock(serviceWorker, [15_000, 60_000])
    const release = modelsServer.holdNextResponse('later-page')
    await newProvider(page, modelsServer, 'gemini-generate-content', 'custom', 'proxy-slow-page'); await discover(page)
    await expect.poll(() => modelsServer.requests.length).toBe(2)
    if (change === 'cancel') {
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Discover models', exact: true })).toBeFocused()
    } else {
        await choosePageSelect(page.getByRole('combobox', { name: 'Endpoint', exact: true }), 'standard')
        await choosePageSelect(page.getByRole('combobox', { name: 'Endpoint', exact: true }), 'custom')
    }
    await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    await expect.poll(() => modelsServer.requests[1]?.aborted).toBe(true)
    await page.getByLabel('Base URL', { exact: true }).fill(modelsServer.connectionBase('gemini-generate-content', 'custom', 'proxy'))
    expect(modelsServer.requests).toHaveLength(2)
    await discover(page); await expect(page.locator('.model-discovery')).toContainText('6 model IDs returned')
    release()
    await clock.runFor(60_000)
    expect(await page.locator('.model-discovery-id').allTextContents()).toEqual(MODELS_FIXTURE_PROXY_IDS)
    expect(modelsServer.requests).toHaveLength(3); expect(modelsServer.translationRequests).toHaveLength(0)
    expect((await saved(page))?.providers ?? []).toEqual([])
    await clock.dispose()
})

test('search and local pages preserve explicit selection without another GET', async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, 'openai-chat', 'custom', 'normal'); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText(`${MODELS_FIXTURE_IDS.length} model IDs returned`)
    await expect(page.locator('.model-discovery-id')).toHaveCount(50)
    await selectModel(page, 'model-1').check(); await page.getByRole('button', { name: 'Next', exact: true }).click(); await selectModel(page, 'model-98').check()
    await page.getByRole('button', { name: 'Previous', exact: true }).click(); await expect(selectModel(page, 'model-1')).toBeChecked()
    await page.getByLabel('Search model IDs', { exact: true }).fill(MODELS_FIXTURE_LONG_ID)
    await expect(page.locator('.model-discovery-id')).toHaveText(MODELS_FIXTURE_LONG_ID)
    await page.getByLabel('Search model IDs', { exact: true }).fill('missing'); await expect(page.locator('.model-discovery')).toContainText('No matching model IDs.')
    expect(modelsServer.requests).toHaveLength(1)
    await page.getByLabel('Search model IDs', { exact: true }).fill('')
    await page.getByRole('button', { name: 'Add selected models (2)', exact: true }).click(); await save(page)
    expect((await saved(page))?.providers[0]?.models.map(model => model.id)).toEqual(['model-1', 'model-98'])
})

for (const protocol of ['openai-chat', 'anthropic-messages', 'gemini-generate-content'] as const) test(`${protocol}: legitimate empty list retains manual entry`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, protocol, 'custom', 'empty'); const before = await snapshot(page); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('No model IDs were returned.')
    await expect(page.locator('.model-discovery-list')).toHaveCount(0); expect(await snapshot(page)).toEqual(before)
    await page.getByLabel('Model ID', { exact: true }).fill('manual-model'); await save(page)
    expect((await saved(page))?.providers[0]?.models[0]?.id).toBe('manual-model'); expect(modelsServer.requests).toHaveLength(1)
})

for (const scenario of ['unavailable', 'method-unavailable', 'invalid', 'later-failure', 'oversized', 'html', 'redirect', 'auth', 'rate'] as const) test(`${scenario}: safe failure exposes no partial list or raw response`, async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId), protocol = scenario === 'later-failure' ? 'anthropic-messages' : 'openai-chat'
    await newProvider(page, modelsServer, protocol, 'custom', scenario); const before = await snapshot(page); await discover(page)
    await expect(page.locator('.model-discovery .alert')).toBeVisible()
    await expect(page.locator('.model-discovery-list')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('private-models-body'); await expect(page.locator('body')).not.toContainText('valid-before-bad-row')
    expect(await snapshot(page)).toEqual(before); expect(modelsServer.requests).toHaveLength(scenario === 'later-failure' ? 2 : 1)
    expect(modelsServer.translationRequests).toHaveLength(0)
    if (scenario === 'unavailable' || scenario === 'method-unavailable') await expect(page.locator('.model-discovery')).toContainText('This service did not provide a model list.')
    await page.getByLabel('Model ID', { exact: true }).fill('manual-after-error'); await save(page)
    expect((await saved(page))?.providers[0]?.models[0]?.id).toBe('manual-after-error')
})

test('1000 returned IDs are bounded with explicit truncation and 50-row local rendering', async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer, 'openai-chat', 'custom', 'limit'); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('1000 model IDs returned')
    await expect(page.locator('.model-discovery')).toContainText('This list was limited.')
    await expect(page.locator('.model-discovery-id')).toHaveCount(50)
    await expect(page.locator('.model-discovery')).toContainText('Page 1 of 20'); expect(modelsServer.requests).toHaveLength(1)
})

for (const change of ['cancel', 'url', 'key', 'section', 'provider'] as const) test(`slow GET ${change}: retire old results and keep the current draft`, async ({ context, extensionId, modelsServer, serviceWorker }) => {
    const page = await options(context, extensionId)
    const clock = await workerTimerClock(serviceWorker, [15_000, 60_000])
    const release = modelsServer.holdNextResponse()
    await newProvider(page, modelsServer, 'openai-chat', 'custom', 'slow'); await discover(page)
    const before = await snapshot(page)
    await expect.poll(() => modelsServer.requests.length).toBe(1)
    if (change === 'cancel') await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    if (change === 'url') await page.getByLabel('Base URL', { exact: true }).fill(modelsServer.connectionBase('openai-chat', 'custom'))
    if (change === 'key') await page.getByLabel(/^API key/).fill('synthetic-new-key')
    if (change === 'section') await page.getByRole('button', { name: 'Actions', exact: true }).click()
    if (change === 'provider') await page.getByRole('button', { name: 'Add provider', exact: true }).click()
    await expect.poll(() => modelsServer.requests[0]?.aborted).toBe(true)
    release()
    await expect(page.locator('.model-discovery-list')).toHaveCount(0); await expect(page.locator('body')).not.toContainText('late-old-model')
    if (change === 'cancel') {
        await expect(page.getByRole('button', { name: 'Discover models', exact: true })).toBeFocused()
        await expect(page.locator('.model-discovery')).toContainText('Cancelled.')
        expect(await snapshot(page)).toEqual(before)
        await page.getByLabel('Model ID', { exact: true }).fill('manual-after-cancel')
        await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('manual-after-cancel')
    }
    if (change === 'section') await page.getByRole('button', { name: 'Providers', exact: true }).click()
    await choosePageSelect(page.getByRole('combobox', { name: 'Endpoint', exact: true }), 'custom')
    await page.getByLabel(/^API key/).fill(MODELS_FIXTURE_KEY)
    await page.getByLabel('Base URL', { exact: true }).fill(modelsServer.connectionBase('openai-chat', 'custom')); await discover(page)
    await expect(page.locator('.model-discovery')).toContainText('3 model IDs returned'); expect(modelsServer.requests).toHaveLength(2)
    await clock.runFor(60_000)
    await expect(page.locator('.model-discovery')).toContainText('3 model IDs returned')
    await clock.dispose()
})

test('latest manual model exhausts capacity without partially adding an earlier selection', async ({ context, extensionId, configureProvider, modelsServer }) => {
    await configureProvider({ apiKey: MODELS_FIXTURE_KEY, model: 'existing', language: 'en' })
    const page = await options(context, extensionId)
    await page.evaluate(async baseUrl => {
        const value = (await chrome.storage.local.get('settings')).settings as Settings
        value.providers[0]!.baseUrl = baseUrl
        value.providers[0]!.models = Array.from({ length: 49 }, (_, index) => ({ id: index ? `configured-${index}` : 'existing', generationPreferences: { reasoning: { mode: 'provider-default' } } }))
        await chrome.storage.local.set({ settings: value })
    }, modelsServer.connectionBase('openai-chat', 'custom'))
    await page.reload(); await discover(page); await expect(page.locator('.model-discovery')).toContainText('3 model IDs returned')
    await expect(selectModel(page, 'existing')).toBeDisabled(); await selectModel(page, 'discovered-a').check(); await expect(selectModel(page, 'discovered-b')).toBeDisabled()
    await page.getByRole('button', { name: 'Add model', exact: true }).click(); await page.getByLabel('Model ID', { exact: true }).fill('manual-last')
    await page.getByRole('button', { name: 'Add selected models (1)', exact: true }).click()
    await expect(page.locator('.model-discovery')).toContainText('A provider can have up to 50 models')
    await expect(page.locator('.model-list .model-select')).toHaveCount(50); await save(page)
    const ids = (await saved(page))?.providers[0]?.models.map(model => model.id)
    expect(ids).toHaveLength(50); expect(ids).toContain('manual-last'); expect(ids).not.toContain('discovered-a')
})

test('a row made default is selected, and its compact button matches the remove icon', async ({ context, extensionId, configureProvider, modelsServer }) => {
    await configureProvider({ apiKey: MODELS_FIXTURE_KEY, model: 'existing', language: 'en', theme: 'light' })
    const selected = 'rgb(236, 242, 254)', page = await options(context, extensionId), row = (id: string) => page.locator('.model-row').filter({ hasText: id })
    await page.getByRole('button', { name: 'Add model', exact: true }).click(); await page.getByLabel('Model ID', { exact: true }).fill('second')
    await row('existing').locator('.model-select').click()
    const action = row('second').getByRole('button', { name: 'Set as default: second', exact: true })
    await expect(action).toHaveCSS('font-size', '12px'); await expect(action).toHaveCSS('height', '28px')
    await expect(row('second').getByRole('button', { name: 'Remove model second', exact: true })).toHaveCSS('height', '28px')
    await page.mouse.move(5, 5); await expect(row('existing')).toHaveCSS('background-color', selected)
    await action.click()
    await expect(row('second').locator('.badge')).toBeVisible(); await expect(row('existing').locator('.badge')).toHaveCount(0)
    await expect(row('second').locator('.model-select')).toHaveAttribute('aria-pressed', 'true')
    await expect(row('existing').locator('.model-select')).toHaveAttribute('aria-pressed', 'false')
    await page.mouse.move(5, 5)
    await expect(row('second')).toHaveCSS('background-color', selected); await expect(row('existing')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('second')
    await save(page); expect((await saved(page))?.providers[0]?.defaultModelId).toBe('second')
    expect(modelsServer.requests).toHaveLength(0)
})

async function frame(page: Page, message: unknown): Promise<unknown> {
    return page.evaluate(message => new Promise((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'provider-models.v1' })
        const timer = setTimeout(() => { port.disconnect(); reject(new Error('No model connection terminal')) }, 5000)
        port.onMessage.addListener((reply: unknown) => { clearTimeout(timer); resolve(reply); port.disconnect() })
        port.onDisconnect.addListener(() => { const _runtimeError = chrome.runtime.lastError; clearTimeout(timer); resolve({ disconnected: true }) })
        port.postMessage(message)
    }), message)
}
test('the checkboxes of the model list have equal borders on all sides at every zoom', async ({ context, extensionId, modelsServer, serviceWorker }, info) => {
    const page = await options(context, extensionId)
    await newProvider(page, modelsServer); await discover(page)
    const checkbox = page.locator('.model-discovery-item input:enabled').first()
    const browser = await context.newCDPSession(page)
    await expect(checkbox).not.toBeChecked()
    // Whole pixels also where macOS shows a 4K display as 2560x1440, which is 1.5 pixels for each CSS pixel.
    expect((await checkbox.boundingBox())!.width * 1.5 % 1).toBe(0)
    for (const zoom of [.9, 1, 1.1, 1.25, 1.5, 1.75, 2.5]) {
        await serviceWorker.evaluate(async (zoom) => {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
            if (tab?.id === undefined) throw new Error('No active tab')
            await chrome.tabs.setZoom(tab.id, zoom)
        }, zoom)
        await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(zoom, 2)
        await checkbox.evaluate((element) => { element.scrollIntoView({ block: 'center' }) })
        // page.screenshot() paints only a part of a zoomed page.
        const { data: image } = await browser.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(info.outputPath(`zoom-${zoom}.png`), image, 'base64')
        // From the middle outwards, the pixels of each border: how far each is from the color inside.
        const sides = await checkbox.evaluate(async (element, image) => {
            const box = element.getBoundingClientRect(), scale = devicePixelRatio
            const picture = new Image()
            picture.src = 'data:image/png;base64,' + image
            await picture.decode()
            const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!
            context.drawImage(picture, 0, 0)
            const x = Math.floor((box.x + box.width / 2) * scale), y = Math.floor((box.y + box.height / 2) * scale)
            const light = (dx: number, dy: number) => { const [r, g, b] = context.getImageData(x + dx, y + dy, 1, 1).data; return (r! + g! + b!) / 3 }
            const inside = light(0, 0)
            return Object.fromEntries(Object.entries({ left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] }).map(([side, [dx, dy]]) => {
                const pixels = Array.from({ length: Math.ceil(box.width * scale / 2) + 2 }, (_, step) => Math.round(Math.abs(light(dx! * step, dy! * step) - inside)))
                return [side, pixels.filter((difference) => difference > 12)]
            }))
        }, image)
        expect(sides.left!.length, `border at ${zoom}`).toBe(Math.max(1, Math.floor(zoom)))
        for (const side of ['right', 'top', 'bottom']) expect(sides[side], `${side} border at ${zoom}`).toEqual(sides.left)
    }
})

test('actual Side Panel sender is denied the temporary model connection Port', async ({ context, extensionId, modelsServer }) => {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    expect(await frame(page, { version: 1, type: 'provider-models.start', requestId: 'side-panel-denied', payload: { connection: { protocol: 'openai-chat', dialect: 'custom', baseUrl: modelsServer.connectionBase('openai-chat', 'custom'), apiKey: MODELS_FIXTURE_KEY } } })).toEqual({ disconnected: true })
    expect(modelsServer.requests).toHaveLength(0); expect(modelsServer.translationRequests).toHaveLength(0)
})
test('Worker rejects a malformed current draft before issuing any GET', async ({ context, extensionId, modelsServer }) => {
    const page = await options(context, extensionId)
    expect(await frame(page, { version: 1, type: 'provider-models.start', requestId: 'bad-draft', payload: { connection: { protocol: 'openai-chat', dialect: 'custom', baseUrl: modelsServer.baseUrl, apiKey: 'bad\r\nkey' } } })).toMatchObject({ type: 'provider-models.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'models-request-invalid' } } })
    expect(modelsServer.requests).toHaveLength(0)
})
