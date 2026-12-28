import { chromium, type BrowserContext, type Page } from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { agreeOnInstall } from '../fixtures/consent'
import { card, expect, test as base, trigger } from '../fixtures/extension'
import { withKernelWorld } from '../fixtures/frame-context'
import { timerClock } from '../fixtures/timer-clock'

const restores = new WeakMap<BrowserContext, () => void>()
const test = base.extend<{ sizingFailure: 'delay' | 'missing' }>({
    sizingFailure: ['delay', { option: true }],
    context: async ({ locale, colorScheme, sizingFailure }, use) => {
        const root = resolve('.output/e2e/quick-sizing-loading'); mkdirSync(root, { recursive: true })
        const directory = mkdtempSync(join(root, 'loader-control-')), target = resolve(directory)
        if (!target.startsWith(root + sep) || !basename(target).startsWith('loader-control-')) throw new Error('Unexpected controlled sizing directory')
        const extension = join(directory, 'extension'); cpSync(resolve('apps/extension/.output/chrome-mv3-e2e'), extension, { recursive: true })
        const script = join(extension, 'card-sizing-ui.js'), original = readFileSync(script)
        if (sizingFailure === 'missing') rmSync(script)
        else writeFileSync(script, 'await new Promise(resolve => { (globalThis.__testSizingReleases ??= []).push(resolve) });\n' + original.toString('utf8') + '\nglobalThis.__testSizingReady = true;\n')
        const context = await chromium.launchPersistentContext(join(directory, 'profile'), { channel: 'chromium', headless: true, locale: locale ?? 'en-US', colorScheme,
            args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
        restores.set(context, () => writeFileSync(script, original))
        try {
            if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker')
            await agreeOnInstall(context)
            await use(context)
        } finally { restores.delete(context); await context.close(); rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
    },
})
const entry = (page: Page) => card(page).getByRole('button', { name: 'Resize card', exact: true })
const failure = (page: Page) => card(page).getByRole('button', { name: 'Resize failed. Retry', exact: true })
async function open(page: Page, selector = '#para'): Promise<void> {
    await page.locator(selector).click({ clickCount: 3, position: { x: 12, y: 12 } }); await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
async function release(page: Page, extensionId: string): Promise<void> {
    await withKernelWorld(page, page.mainFrame(), extensionId, async (inspector, contextId) => {
        const read = async (expression: string) => (await inspector.send('Runtime.evaluate', { contextId, expression, returnByValue: true })).result.value as unknown
        await expect.poll(() => read('globalThis.__testSizingReleases?.length')).toBe(1)
        await read('globalThis.__testSizingReleases.splice(0).forEach(resolve => resolve())')
        await expect.poll(() => read('globalThis.__testSizingReady === true')).toBe(true)
    })
}

test('4999/5000 loading deadline rejects a late automatic mount and explicit Retry preserves the result', async ({ configureProvider, openFixturePage, server, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await openFixturePage('card'), clock = await timerClock(page, extensionId, { delays: [5000] })
    await open(page); const result = await card(page).locator('.ai-card__result').textContent()
    await expect(card(page).locator('.ai-card__sizing > *')).toHaveCount(0)
    await clock.runFor(4999); await expect(failure(page)).toHaveCount(0); await clock.runFor(1); await expect(failure(page)).toBeEnabled()
    await release(page, extensionId); await expect(failure(page)).toBeEnabled(); await expect(entry(page)).toHaveCount(0)
    await failure(page).click(); await expect(entry(page)).toBeEnabled(); await expect(entry(page)).toHaveCount(1)
    expect(await card(page).locator('.ai-card__result').textContent()).toBe(result); expect(server.requests).toHaveLength(1)
    await entry(page).press('ArrowRight'); expect(await page.locator('limid-quick-ui').evaluate(node => node.getBoundingClientRect().width)).toBe(376)
    await clock.runFor(5001); expect(server.requests).toHaveLength(1); await clock.dispose()
})

test.describe('actual missing sizing resource', () => {
    test.use({ sizingFailure: 'missing' })
    test('keeps copying and closing available, and a restored resource uses a fresh explicit Retry', async ({ configureProvider, openFixturePage, context, server, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage('card'), clock = await timerClock(page, extensionId, { delays: [5000] })
        await open(page); await expect(failure(page)).toBeEnabled(); const result = await card(page).locator('.ai-card__result').textContent()
        await card(page).getByRole('button', { name: 'Copy', exact: true }).click(); await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        restores.get(context)!(); await failure(page).click(); await expect(entry(page)).toBeEnabled()
        expect(await card(page).locator('.ai-card__result').textContent()).toBe(result); expect(server.requests).toHaveLength(1)
        await card(page).getByRole('button', { name: 'Close', exact: true }).click(); await expect(card(page)).toHaveCount(0)
        await clock.runFor(5001); expect(server.requests).toHaveLength(1); await clock.dispose()
    })
})

test('closing during a held import rejects its actual late callback and a new card owns one default UI', async ({ configureProvider, openFixturePage, server, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await openFixturePage('card'), clock = await timerClock(page, extensionId, { delays: [5000] })
    await open(page); const oldSlot = await card(page).locator('.ai-card__sizing').elementHandle()
    if (!oldSlot) throw new Error('No current stable sizing slot')
    await card(page).getByRole('button', { name: 'Close', exact: true }).click(); await expect(card(page)).toHaveCount(0)
    await release(page, extensionId); await clock.runFor(5001)
    expect(await oldSlot.evaluate(node => ({ connected: node.isConnected, children: node.childElementCount }))).toEqual({ connected: false, children: 0 })
    await expect(card(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
    await open(page, '#second'); await expect(entry(page)).toBeEnabled(); await expect(entry(page)).toHaveCount(1)
    expect(await page.locator('limid-quick-ui').evaluate(node => node.getBoundingClientRect().width)).toBe(360)
    await expect(page.locator('limid-quick-ui')).not.toHaveAttribute('data-sized'); await expect.poll(() => server.requests.length).toBe(2)
    await oldSlot.dispose(); await clock.dispose()
})
