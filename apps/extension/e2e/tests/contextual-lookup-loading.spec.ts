import { chromium } from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { agreeOnInstall } from '../fixtures/consent'
import { test as base, expect } from '../fixtures/extension'
import { AUTO_SOURCE, automaticSurface, selectAutomaticOriginal } from '../fixtures/automatic-contextual-lookup'
import { timerClock, timerClockSource, type TimerClock } from '../fixtures/timer-clock'
import { withKernelWorld } from '../fixtures/frame-context'
import { expectOriginalSpeaker } from '../fixtures/quick-original'

interface LoadingFixtures { resourceFailure: 'delay' | 'missing' }
const controlled = base.extend<LoadingFixtures>({
    resourceFailure: ['delay', { option: true }],
    context: async ({ locale, colorScheme, resourceFailure }, use) => {
        const review = resolve('.output/e2e/contextual-lookup-loading'); mkdirSync(review, { recursive: true })
        const directory = mkdtempSync(join(review, 'loader-control-')), target = resolve(directory)
        if (!target.startsWith(review + sep) || !basename(target).startsWith('loader-control-')) throw new Error('Unexpected controlled resource directory')
        const extension = join(directory, 'extension'), script = join(extension, 'contextual-lookup-ui.js')
        cpSync(resolve('apps/extension/.output/chrome-mv3-e2e'), extension, { recursive: true })
        const original = readFileSync(script)
        if (resourceFailure === 'delay') writeFileSync(script, 'await new Promise(resolve => { (globalThis.__testContextualScriptReleases ??= []).push(resolve) });\n' + original.toString('utf8') + '\nglobalThis.__testContextualScriptReady = true;\n')
        else rmSync(script)
        const context = await chromium.launchPersistentContext(join(directory, 'profile'), { channel: 'chromium', headless: true, locale: locale ?? 'en-US', colorScheme,
            args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
        resourceRestores.set(context, () => writeFileSync(script, original))
        try {
            if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker')
            await agreeOnInstall(context)
            await context.addInitScript('if (location.pathname === "/sidepanel.html") ' + timerClockSource([500, 5000]))
            await use(context)
        } finally {
            resourceRestores.delete(context); await context.close()
            // The immutable absolute target was checked before copying or recursive cleanup.
            rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        }
    },
})
const resourceRestores = new WeakMap<object, () => void>()
const failure = (ui: Awaited<ReturnType<typeof automaticSurface>>) => ui.root.getByRole('button', { name: /controls unavailable: Retry$/ })
async function releaseDelayedScript(ui: Awaited<ReturnType<typeof automaticSurface>>, extensionId: string): Promise<void> {
    await withKernelWorld(ui.page, ui.page.mainFrame(), extensionId, async (inspector, contextId) => {
        const read = async (expression: string) => (await inspector.send('Runtime.evaluate', { contextId, expression, returnByValue: true })).result.value as unknown
        await expect.poll(() => read('Boolean(globalThis.__testContextualScriptReleases?.length)')).toBe(true)
        await read('globalThis.__testContextualScriptReleases.splice(0).forEach(release => release())')
        await expect.poll(() => read('globalThis.__testContextualScriptReady === true')).toBe(true)
    })
}

for (const surface of ['panel', 'quick'] as const) {
    controlled.describe(surface + ' delayed contextual script', () => {
        controlled.use({ resourceFailure: 'delay' })
        controlled('five-second timeout and late API bind only the current task; Retry never submits old selection', async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); let clock!: TimerClock
            const ui = await automaticSurface(surface, context, extensionId, server, 'en', AUTO_SOURCE, async page => { clock = await timerClock(page, extensionId, { delays: [500, 5000], installed: surface === 'panel' }) })
            if (surface === 'panel') { await ui.field.fill(AUTO_SOURCE + ' New draft.'); await selectAutomaticOriginal(ui) }

            const before = server.requests.length
            await expect(ui.root.getByRole('button', { name: 'Loading lookup…', exact: true })).toHaveCount(0)
            await clock.runFor(4999); await expect(failure(ui)).toHaveCount(0); await clock.runFor(1)
            await expect(failure(ui)).toBeVisible()
            if (surface === 'quick') {
                const original = ui.root.locator('.ai-card__fallback p')
                await expect(original).toHaveText(AUTO_SOURCE)
                await expectOriginalSpeaker(ui.root, original)
            }
            expect(server.requests).toHaveLength(before)
            await releaseDelayedScript(ui, extensionId); await failure(ui).click(); expect(await ui.automatic.isChecked()).toBe(false)
            expect(await ui.field.inputValue()).toBe(surface === 'panel' ? AUTO_SOURCE + ' New draft.' : AUTO_SOURCE)
            await clock.runFor(650); expect(server.requests).toHaveLength(before); await clock.dispose()
            expect(await ui.root.locator('textarea').count()).toBe(1)
            if (surface === 'quick') await expectOriginalSpeaker(ui.root, ui.field)
        })
    })
    controlled.describe(surface + ' missing contextual script', () => {
        controlled.use({ resourceFailure: 'missing' })
        controlled('real load failure keeps manual/result controls and current resource Retry sends no automatic request', async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok' }); let clock!: TimerClock
            const ui = await automaticSurface(surface, context, extensionId, server, 'en', AUTO_SOURCE, async page => { clock = await timerClock(page, extensionId, { delays: [500, 5000], installed: surface === 'panel' }) })
            await expect(failure(ui)).toBeVisible(); const before = server.requests.length
            if (surface === 'panel') {
                await selectAutomaticOriginal(ui); await expect(ui.manual).toBeEnabled(); await ui.manual.click()
                await expect(ui.root).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(before + 1)

                await expect(failure(ui)).toBeVisible()
            } else {
                await expect(ui.root.locator('.ai-card__fallback p')).toHaveText(AUTO_SOURCE)
                await expect(ui.field).toHaveCount(0)
                const result = await ui.root.locator('.ai-card__result').textContent()
                await ui.root.getByRole('button', { name: 'Copy', exact: true }).click(); await expect(ui.root.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
                await expect(ui.root.getByRole('button', { name: 'Open in side panel', exact: true })).toBeEnabled()
                expect(await ui.root.locator('.ai-card__result').textContent()).toBe(result)
            }
            const count = server.requests.length
            resourceRestores.get(context)!(); await failure(ui).click(); expect(await ui.automatic.isChecked()).toBe(false)
            await expect(ui.field).toHaveValue(AUTO_SOURCE)
            await clock.runFor(650); expect(server.requests).toHaveLength(count); await clock.dispose()
        })
    })
}
