import { chromium, type BrowserContext } from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { agreeOnInstall } from '../fixtures/consent'
import { card, expect, selectElementText, test as base, trigger } from '../fixtures/extension'
import { timerClock } from '../fixtures/timer-clock'
import { withKernelWorld } from '../fixtures/frame-context'

const restores = new WeakMap<BrowserContext, () => void>()
const test = base.extend<{ lexerFailure: 'delay' | 'missing' }>({
    lexerFailure: ['missing', { option: true }],
    context: async ({ locale, colorScheme, lexerFailure }, use) => {
        const root = resolve('.output/e2e/markdown-lexer-loading/lexer-loading'); mkdirSync(root, { recursive: true })
        const directory = mkdtempSync(join(root, 'controlled-')), target = resolve(directory)
        if (!target.startsWith(root + sep) || !basename(target).startsWith('controlled-')) throw new Error('Unexpected controlled lexer directory')
        const extension = join(directory, 'extension'); cpSync(resolve('apps/extension/.output/chrome-mv3-e2e'), extension, { recursive: true })
        const script = join(extension, 'markdown-lexer.js'), original = readFileSync(script)
        if (lexerFailure === 'missing') rmSync(script)
        else writeFileSync(script, 'await new Promise(resolve => { (globalThis.__testLexerReleases ??= []).push(resolve) });\n' + original.toString('utf8') + '\nglobalThis.__testLexerReady = true;\n')
        const context = await chromium.launchPersistentContext(join(directory, 'profile'), { channel: 'chromium', headless: true, locale: locale ?? 'en-US', colorScheme,
            args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
        restores.set(context, () => writeFileSync(script, original))
        try { if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker'); await agreeOnInstall(context); await use(context) }
        finally { restores.delete(context); await context.close(); rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
    },
})
for (const failure of ['delay', 'missing'] as const) {
    test.describe('actual ' + failure + ' lexer', () => {
        test.use({ lexerFailure: failure })
        test('keeps the complete raw result and retries only its independent display', async ({ configureProvider, context, openFixturePage, server, extensionId }) => {
            await configureProvider({ apiKey: 'sk-markdown' })
            const page = await openFixturePage(), clock = await timerClock(page, extensionId, { delays: [5000] })
            await page.bringToFront(); await selectElementText(page, '#para'); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
            const retry = card(page).getByRole('button', { name: 'Retry display', exact: true })
            if (failure === 'delay') { await clock.runFor(4999); await expect(retry).toHaveCount(0); await clock.runFor(1) }
            await expect(retry).toBeVisible(); const raw = await card(page).locator('.plain').textContent()
            expect(raw).toContain('# Title'); expect(raw).toContain('https://example.com/a.png'); expect(server.requests).toHaveLength(1)
            if (failure === 'delay') await withKernelWorld(page, page.mainFrame(), extensionId, async (inspector, contextId) => {
                const read = async (expression: string) => (await inspector.send('Runtime.evaluate', { contextId, expression, returnByValue: true })).result.value as unknown
                await expect.poll(() => read('Boolean(globalThis.__testLexerReleases?.length)')).toBe(true)
                await read('globalThis.__testLexerReleases.splice(0).forEach(release => release())')
                await expect.poll(() => read('globalThis.__testLexerReady === true')).toBe(true)
            })
            restores.get(context)!(); await retry.click(); await expect(card(page).locator('.ai-markdown strong')).toHaveText('bold')
            await expect(card(page).locator('img,script,[href^="javascript:"]')).toHaveCount(0)
            await card(page).getByRole('button', { name: 'Copy', exact: true }).click(); await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
            expect(server.requests).toHaveLength(1); await expect(card(page).locator('.ai-card__text')).toContainText('pic')
            await clock.dispose()
        })
    })
}
