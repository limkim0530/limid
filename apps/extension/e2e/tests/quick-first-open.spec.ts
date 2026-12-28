import { chromium, type Page } from '@playwright/test'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { agreeOnInstall } from '../fixtures/consent'
import { card, expect, test as base, trigger } from '../fixtures/extension'
import { withKernelWorld } from '../fixtures/frame-context'
import { timerClock } from '../fixtures/timer-clock'

/** The first card of a page keeps its height while its optional scripts arrive. */
const SCRIPTS = { source: 'contextual-lookup-ui.js', sizing: 'card-sizing-ui.js' } as const
type Script = keyof typeof SCRIPTS
const test = base.extend({
    context: async ({ locale, colorScheme }, use) => {
        const root = resolve(tmpdir()), directory = mkdtempSync(join(root, 'limid-e2e-')), target = resolve(directory)
        if (!target.startsWith(root + sep) || !basename(target).startsWith('limid-e2e-')) throw new Error('Unexpected controlled extension directory')
        const extension = join(directory, 'extension')
        cpSync(resolve(import.meta.dirname, '../../.output/chrome-mv3-e2e'), extension, { recursive: true })
        for (const [name, file] of Object.entries(SCRIPTS)) {
            const path = join(extension, file)
            writeFileSync(path, `await new Promise(resolve => { (globalThis.__testScripts ??= {}).${name} = resolve });\n` + readFileSync(path, 'utf8'))
        }
        const context = await chromium.launchPersistentContext(join(directory, 'profile'), { channel: 'chromium', headless: true, locale: locale ?? 'en-US', colorScheme,
            args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
        try {
            if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker')
            await agreeOnInstall(context)
            await use(context)
        } finally { await context.close(); rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
    },
})
async function release(page: Page, extensionId: string, script: Script): Promise<void> {
    await withKernelWorld(page, page.mainFrame(), extensionId, async (inspector, contextId) => {
        const read = async (expression: string) => (await inspector.send('Runtime.evaluate', { contextId, expression, returnByValue: true })).result.value as unknown
        await expect.poll(() => read(`typeof globalThis.__testScripts?.${script}`)).toBe('function')
        await read(`globalThis.__testScripts.${script}()`)
    })
}
interface Sample { top: number; height: number; sources: number; source: number }
type Recorder = typeof globalThis & { __samples: Sample[] }
/** Reads the card in every frame and right after every change of its content, so no state between two renders is missed. */
async function record(page: Page): Promise<void> {
    await card(page).evaluate(node => {
        const samples: Sample[] = (globalThis as Recorder).__samples = []
        const read = (): void => {
            const box = node.getBoundingClientRect()
            const sources = [...node.querySelectorAll('.ai-card__fallback p, .ai-card__lookup-source textarea')].map(source => source.getBoundingClientRect().height).filter(height => height > 0)
            const sample = { top: box.top, height: box.height, sources: sources.length, source: sources[0] ?? 0 }
            if (JSON.stringify(samples.at(-1)) !== JSON.stringify(sample)) samples.push(sample)
        }
        new MutationObserver(read).observe(node, { subtree: true, childList: true, attributes: true })
        const frame = (): void => { read(); requestAnimationFrame(frame) }
        read(); requestAnimationFrame(frame)
    })
}
const samples = (page: Page): Promise<Sample[]> => page.evaluate(() => (globalThis as Recorder).__samples)
const size = (page: Page) => card(page).locator('.ai-card__size')

interface Case { name: string; text: string; layout?: 'standard' | 'compact'; density?: 'comfortable' | 'compact'; fontSize?: 'default' | 'large'; order?: Script[] }
const LONG = 'Each spring the river rises above the lower meadow, and the whole village walks up to the old mill to watch it. '
const CASES: Case[] = [
    { name: 'a short sentence', text: 'The quick brown fox jumps over the lazy dog.' },
    { name: 'a short sentence, resize script first', text: 'The quick brown fox jumps over the lazy dog.', order: ['sizing', 'source'] },
    { name: 'a long text', text: LONG.repeat(9) },
    { name: 'a long text with compact spacing and large text', text: LONG.repeat(9), density: 'compact', fontSize: 'large' },
    { name: 'the compact card', text: 'The quick brown fox jumps over the lazy dog.', layout: 'compact', order: ['sizing'] },
]
const BOTH: Script[] = ['source', 'sizing']
for (const { name, text, layout = 'standard', density = 'comfortable', fontSize = 'default', order = BOTH } of CASES) {
    test(`${name} keeps the first card still while its scripts load`, async ({ configureProvider, openFixturePage, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', density, fontSize, quickCard: { layout } })
        const page = await openFixturePage('card')
        await page.locator('#para').evaluate((node, text) => { node.textContent = text }, text)
        const clock = await timerClock(page, extensionId, { delays: [5000] })
        await page.locator('#para').click({ clickCount: 3, position: { x: 12, y: 12 } })
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__sizing > *')).toHaveCount(0)
        await expect(card(page).locator('.ai-card__fallback p')).toHaveCount(layout === 'standard' ? 1 : 0)

        await record(page)
        for (const script of order) {
            await release(page, extensionId, script)
            await expect(script === 'source' ? card(page).locator('textarea') : size(page)).toBeVisible()
        }
        await expect(size(page)).toBeEnabled()
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        const seen = await samples(page), first = seen[0]!
        expect(first.sources).toBe(layout === 'standard' ? 1 : 0)
        for (const sample of seen) {
            expect(sample.sources, JSON.stringify(seen)).toBe(first.sources)
            for (const key of ['height', 'top', 'source'] as const) expect(Math.abs(sample[key] - first[key]), key + ' ' + JSON.stringify(seen)).toBeLessThan(0.1)
        }
        await clock.dispose()
    })
}
