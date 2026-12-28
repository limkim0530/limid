import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import type { Locale, Settings, Theme } from '@limid/contracts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { optionsMessages } from '../../src/i18n/messages/options'
import { card, expect, resizeViewport, selectControlText, selectElementText, test, trigger, waitForKernelReady } from '../fixtures/extension'
import { includeKeys, unlockKeys } from '../fixtures/backup-snapshot'
import { siteThemeOrder, type SiteThemeOrderEvidence } from '../fixtures/site-theme-order'

const background = { light: 'rgba(255, 255, 255, 0.88)', dark: 'rgba(20, 25, 36, 0.88)' }
const triggerBackground = { light: 'rgba(255, 255, 255, 0.88)', dark: 'rgba(20, 25, 36, 0.88)' }
const quickHost = (page: Page) => page.locator('limid-quick-ui')
const sites = (page: Page, locale: Locale = 'en') => page.getByRole('region', { name: optionsMessages[locale]['sites.label'], exact: true })
const siteTheme = (page: Page) => sites(page).getByRole('group', { name: '127.0.0.1', exact: true }).getByRole('combobox', { name: optionsMessages.en['sites.theme'], exact: true })

async function general(context: BrowserContext, extensionId: string, locale: Locale = 'en'): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'sites')
    await expect(sites(page, locale)).toBeVisible()
    return page
}
async function add(page: Page, pattern: string, locale: Locale = 'en'): Promise<Locator> {
    await chooseGeneralGroup(page, 'sites')
    const section = sites(page, locale)
    await section.getByRole('textbox', { name: optionsMessages[locale]['sites.overrideInput'], exact: true }).fill(pattern)
    await section.getByRole('button', { name: optionsMessages[locale]['sites.overrideAdd'], exact: true }).click()
    return section.getByRole('group', { name: pattern, exact: true })
}
async function theme(field: Locator, value: Theme | '', locale: Locale = 'en'): Promise<void> {
    await chooseGeneralGroup(field.page(), 'sites')
    await choosePageSelect(field.getByRole('combobox', { name: optionsMessages[locale]['sites.theme'], exact: true }), value)
}
async function save(page: Page, locale: Locale = 'en'): Promise<void> {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await button.click(); await expect(button).toBeDisabled()
}
async function current(page: Page): Promise<Settings> {
    return page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
}
async function colors(host: Locator, card: Locator, value: Theme, resolved: 'light' | 'dark'): Promise<void> {
    if (value === 'system') await expect(host).not.toHaveAttribute('data-theme')
    else await expect(host).toHaveAttribute('data-theme', value)
    await expect.poll(() => card.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(background[resolved])
}
async function open(page: Page, selector = '#para'): Promise<void> {
    await page.mouse.click(5, 5)
    await page.evaluate(() => document.getSelection()?.removeAllRanges())
    await selectElementText(page, selector)
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
function evidence(info: TestInfo, value: SiteThemeOrderEvidence): void {
    const dir = resolve('.output/e2e/site-theme'); mkdirSync(dir, { recursive: true })
    writeFileSync(resolve(dir, info.title.replace(/[^a-z0-9-]/gi, '_') + '.json'), JSON.stringify({ date: new Date().toISOString(), test: info.title, build: 'chrome-mv3-e2e', source: 'Real Worker responses and real Quick handles held only in the verified extension isolated world', value }, null, 2) + '\n')
}

test.describe('per-site themes', () => {
    for (const pair of [{ global: 'light', local: 'dark' }, { global: 'dark', local: 'light' }] as const) {
        test(`keeps two open page cards on their own themes and updates only visuals: ${pair.global}/${pair.local}`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
            await configureProvider({ apiKey: 'sk-ok', theme: pair.global, language: 'en' })
            const options = await general(context, extensionId), hostRule = await add(options, '127.0.0.1'), pathRule = await add(options, '127.0.0.1/pages/editing')
            await theme(hostRule, pair.local); await theme(pathRule, pair.global); await save(options)
            const page = await openFixturePage(), editing = await openFixturePage('editing')
            await selectElementText(page, '#para')
            await expect.poll(() => trigger(page).evaluate(node => getComputedStyle(node).backgroundColor)).toBe(triggerBackground[pair.local])
            await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
            await selectControlText(editing, '#ta', 7, 18); await trigger(editing).click()
            await expect(card(editing)).toHaveAttribute('data-status', 'completed')
            await colors(quickHost(page), card(page), pair.local, pair.local)
            await colors(quickHost(editing), card(editing), pair.global, pair.global)
            const old = await quickHost(page).elementHandle(), raw = await card(page).locator('.ai-card__text').textContent(), requests = server.requests.length
            const panel = await context.newPage(); await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
            await expect(panel.locator('html')).toHaveAttribute('data-theme', pair.global)
            await theme(hostRule, pair.global); await save(options)
            await colors(quickHost(page), card(page), pair.global, pair.global)
            await colors(quickHost(editing), card(editing), pair.global, pair.global)
            expect(await old.evaluate(node => node.isConnected)).toBe(true)
            expect(await card(page).locator('.ai-card__text').textContent()).toBe(raw)
            expect(server.requests.length).toBe(requests)
            await expect(card(editing).getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
            await expect(options.locator('html')).toHaveAttribute('data-theme', pair.global)
            await expect(panel.locator('html')).toHaveAttribute('data-theme', pair.global)
            const unmatched = await context.newPage(); await unmatched.goto(server.pageUrl('basic').replace('127.0.0.1', 'localhost'))
            await waitForKernelReady(unmatched, extensionId)
            await selectElementText(unmatched, '#para')
            await expect.poll(() => trigger(unmatched).evaluate(node => getComputedStyle(node).backgroundColor)).toBe(triggerBackground[pair.global])
            expect(server.requests.length).toBe(requests)
        })
    }

    test('inherits host theme independently of path languages and false switches, then resumes inheritance after omission and deletion', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark', language: 'en' })
        const options = await general(context, extensionId), broad = await add(options, '127.0.0.1'), path = await add(options, '127.0.0.1/pages/basic')
        await theme(broad, 'light')
        await choosePageSelect(path.getByRole('combobox', { name: 'Source language', exact: true }), 'en')
        await choosePageSelect(path.getByRole('combobox', { name: 'Target language', exact: true }), 'ja')
        await choosePageSelect(path.getByRole('combobox', { name: 'Translate on selection', exact: true }), 'false')
        await save(options)
        const page = await openFixturePage(); await open(page)
        await colors(quickHost(page), card(page), 'light', 'light')
        expect(server.requests[0]?.body).toMatchObject({ messages: [expect.any(Object), { content: expect.stringContaining('Japanese') }] })
        expect(server.requests[0]?.body).toMatchObject({ messages: [expect.any(Object), { content: expect.stringContaining('The quick brown fox') }] })
        await theme(path, 'system'); await save(options)
        await page.emulateMedia({ colorScheme: 'dark' }); await colors(quickHost(page), card(page), 'system', 'dark')
        await theme(path, ''); await save(options)
        await colors(quickHost(page), card(page), 'light', 'light')
        expect((await current(options)).sites.overrides[1]).toEqual({ pattern: '127.0.0.1/pages/basic', sourceLanguage: 'en', targetLanguage: 'ja', autoOpen: false })
        await path.getByRole('button', { name: 'Remove preference for 127.0.0.1/pages/basic', exact: true }).click(); await save(options)
        await colors(quickHost(page), card(page), 'light', 'light')
        expect(server.requests.length).toBe(1)
    })

    test('uses actual system media colors in floating trigger and compact pinned card without changing the forced root or starting another task', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark', language: 'en', quickCard: { layout: 'compact', startPinned: true } })
        const options = await general(context, extensionId), rule = await add(options, '127.0.0.1')
        await theme(rule, 'system'); await save(options)
        const page = await openFixturePage()
        for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme })
            await selectElementText(page, '#para')
            await expect.poll(() => trigger(page).evaluate(node => getComputedStyle(node).backgroundColor)).toBe(triggerBackground[colorScheme])
            await page.mouse.click(5, 5)
        }
        await open(page); await colors(quickHost(page), card(page), 'system', 'dark')
        await expect(quickHost(page)).toHaveAttribute('data-layout', 'compact')
        await expect(card(page).getByRole('button', { name: 'Unpin card', exact: true })).toHaveAttribute('aria-pressed', 'true')
        const handle = await quickHost(page).elementHandle(), requests = server.requests.length
        await page.emulateMedia({ colorScheme: 'light' }); await colors(quickHost(page), card(page), 'system', 'light')
        await theme(rule, 'light'); await save(options)
        await page.emulateMedia({ colorScheme: 'dark' }); await colors(quickHost(page), card(page), 'light', 'light')
        expect(await handle.evaluate(node => node.isConnected)).toBe(true)
        expect(server.requests.length).toBe(requests)
        await expect(options.locator('html')).toHaveAttribute('data-theme', 'dark')
        await sites(options).getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).check(); await save(options)
        await expect(card(page)).toHaveCount(0)
        await theme(rule, 'dark'); await save(options)
        await selectElementText(page, '#para'); await expect(trigger(page)).toHaveCount(0)
        expect(server.requests.length).toBe(requests)
    })

    test('shows rules in the page font', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'zh-CN' })
        const options = await general(context, extensionId, 'zh-CN'), section = sites(options, 'zh-CN')
        const rule = section.getByRole('textbox', { name: optionsMessages['zh-CN']['sites.input'], exact: true })
        await rule.fill('github.com'); await rule.press('Enter')
        const font = (node: Element) => getComputedStyle(node).fontFamily
        await expect(section.locator('code')).toHaveText('github.com')
        expect(await section.locator('code').evaluate(font)).toBe(await rule.evaluate(font))
    })

    test('retains a conflicting draft until Reload adopts the saved theme', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en' })
        const options = await general(context, extensionId), rule = await add(options, '127.0.0.1')
        await theme(rule, 'light'); await save(options)
        await theme(rule, 'dark')
        const second = await general(context, extensionId)
        await theme(sites(second).getByRole('group', { name: '127.0.0.1', exact: true }), 'system'); await save(second)
        await expect(options.getByRole('button', { name: 'Discard edits & load latest', exact: true })).toBeVisible()
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.getByRole('alert').filter({ hasText: 'Could not save settings' })).toBeVisible()
        await expect(siteTheme(options)).toHaveAttribute('data-value', 'dark')
        expect((await current(options)).sites.overrides[0]?.theme).toBe('system')
        await options.getByRole('button', { name: 'Discard edits & load latest', exact: true }).click()
        await expect(siteTheme(options)).toHaveAttribute('data-value', 'system'); expect(server.requests.length).toBe(0)
    })

    test('round-trips all deliberate site values through product Export/Reset/Import and rejects a bad theme before writing any block', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en' })
        const options = await general(context, extensionId)
        for (const [pattern, value] of [['127.0.0.1', 'dark'], ['127.0.0.1/pages/system', 'system'], ['light.example', 'light'], ['inherit.example', '']] as const) {
            await theme(await add(options, pattern), value)
        }
        await save(options)
        await chooseGeneralGroup(options, 'data')
        const before = await current(options), segment = options.locator('[data-backup-segment="export"]')
        await includeKeys(segment)
        const [download] = await Promise.all([options.waitForEvent('download'), segment.getByRole('button', { name: 'Export backup', exact: true }).click()])
        const raw = readFileSync(await download.path()), file = JSON.parse(raw.toString('utf8')) as { settings: Settings }
        expect(file.settings.sites).toEqual(before.sites)
        const invalid = structuredClone(file); invalid.settings.sites.overrides[0]!.theme = 'inherit' as Theme
        await chooseGeneralGroup(options, 'data')
        await chooseBackupFile(options.locator('input[type="file"]'), { name: 'bad-theme.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid)) })
        await expect(options.locator('[data-backup-summary]')).toHaveCount(0); expect(await current(options)).toEqual(before)
        await chooseGeneralGroup(options, 'reset')
        await options.getByRole('button', { name: 'Reset all settings', exact: true }).click()
        await options.getByRole('button', { name: 'Reset now', exact: true }).click()
        await expect(options.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
        await chooseGeneralGroup(options, 'sites')
        await expect(sites(options)).toBeVisible(); await expect(sites(options).locator('.site-override')).toHaveCount(0)
        await chooseGeneralGroup(options, 'data')
        await chooseBackupFile(options.locator('input[type="file"]'), { name: 'current.json', mimeType: 'application/json', buffer: raw })
        const summary = options.locator('[data-backup-summary]'); await expect(summary).toBeVisible()
        await unlockKeys(summary)
        await summary.getByRole('button', { name: 'Import', exact: true }).click()
        await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(options.locator('[data-backup-results]')).toBeVisible()
        expect((await current(options)).sites).toEqual(before.sites)
        expect((await current(options)).providers).toEqual(before.providers)
        await options.reload(); await openGeneralGroup(options, 'sites')
        await expect(siteTheme(options)).toHaveAttribute('data-value', 'dark')
        expect(server.requests.length).toBe(0)
    })
})

test.describe('delayed real Quick handle and policy ordering', () => {
    for (const [initial, latest] of [['light', 'dark'], ['dark', 'light'], ['dark', 'system']] as const) {
        test(`adopts ${initial} to ${latest} when a mounted handle finally reaches the Kernel`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en' })
            const options = await general(context, extensionId), rule = await add(options, '127.0.0.1')
            await theme(rule, initial); await save(options)
            const page = await openFixturePage(), control = await siteThemeOrder(page, extensionId)
            try {
                await page.emulateMedia({ colorScheme: 'light' })
                await control.holdOpens(); await open(page)
                await expect.poll(async () => (await control.state()).pendingOpens).toEqual([1])
                await colors(quickHost(page), card(page), initial, initial)
                const handle = await quickHost(page).elementHandle(), raw = await card(page).locator('.ai-card__text').textContent(), requests = server.requests.length
                await theme(rule, latest); await save(options)
                await expect.poll(async () => (await control.state()).policies.some(item => item.delivered && (item.reply as { payload?: { theme?: Theme } }).payload?.theme === latest)).toBe(true)
                expect((await control.state()).opens[0]?.themes).toEqual([])
                await colors(quickHost(page), card(page), initial, initial)
                await control.releaseOpen(1)
                await colors(quickHost(page), card(page), latest, latest === 'system' ? 'light' : latest)
                const result = await control.state()
                expect(result.opens[0]).toMatchObject({ initialTheme: initial, themes: [latest], locales: [], updates: 0, closed: false })
                expect(await handle.evaluate(node => node.isConnected)).toBe(true)
                expect(await card(page).locator('.ai-card__text').textContent()).toBe(raw)
                expect(server.requests.length).toBe(requests)
                evidence(info, result); await control.restore()
            } finally { await control.dispose() }
        })
    }

    for (const reason of ['pagehide', 'path', 'paused', 'self-close'] as const) {
        test(`closes or ignores a mounted handle retired by ${reason} without applying the current theme`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en', quickCard: { startPinned: true } })
            const options = await general(context, extensionId), rule = await add(options, '127.0.0.1')
            await theme(rule, 'light'); await save(options)
            const page = await openFixturePage(), control = await siteThemeOrder(page, extensionId)
            try {
                await control.holdOpens(); await open(page)
                await expect.poll(async () => (await control.state()).pendingOpens).toEqual([1])
                await theme(rule, 'dark')
                if (reason === 'paused') await sites(options).getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).check()
                await save(options)
                await expect.poll(async () => (await control.state()).policies.some(item => item.delivered && (item.reply as { payload?: { theme?: Theme } }).payload?.theme === 'dark')).toBe(true)
                if (reason === 'pagehide') await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
                if (reason === 'path') {
                    await page.evaluate(() => history.pushState({}, '', '/pages/other'))
                    await expect.poll(async () => (await control.state()).policies.some(item => item.path === '/pages/other' && item.delivered)).toBe(true)
                }
                if (reason === 'self-close') await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click()
                await control.releaseOpen(1); await expect(card(page)).toHaveCount(0)
                const result = await control.state()
                expect(result.opens[0]).toMatchObject({ themes: [], locales: [], updates: 0, closed: true })
                expect(server.requests.length).toBe(1)
                evidence(info, result); await control.restore()
            } finally { await control.dispose() }
        })
    }

    test('keeps the newer open alive when the older mounted handle returns last', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en', quickCard: { startPinned: true } })
        const options = await general(context, extensionId), rule = await add(options, '127.0.0.1')
        await theme(rule, 'light'); await save(options)
        const page = await openFixturePage('card'), control = await siteThemeOrder(page, extensionId)
        try {
            await resizeViewport(page, { width: 1280, height: 800 })
            await control.holdOpens(2); await open(page, '#para')
            await expect.poll(async () => (await control.state()).pendingOpens).toEqual([1])
            // Move the real pinned card away from the second paragraph before selecting it with the mouse.
            await card(page).locator('.ai-card__handle').focus()
            for (let step = 0; step < 16; step += 1) await page.keyboard.press('Shift+ArrowRight')
            const paragraph = await page.locator('#second').boundingBox(), moved = await quickHost(page).boundingBox()
            expect(moved!.x).toBeGreaterThan(paragraph!.x + paragraph!.width)
            await theme(rule, 'dark'); await save(options)
            await selectElementText(page, '#second'); await trigger(page).click()
            await expect.poll(async () => (await control.state()).pendingOpens).toEqual([1, 2])
            await expect(card(page).last()).toHaveAttribute('data-status', 'completed')
            await control.releaseOpen(2)
            await expect.poll(async () => (await control.state()).opens[1]?.themes).toEqual(['dark'])
            await control.releaseOpen(1); await expect(card(page)).toHaveCount(1)
            await colors(quickHost(page), card(page), 'dark', 'dark')
            const result = await control.state()
            expect(result.opens[0]).toMatchObject({ themes: [], closed: true })
            expect(result.opens[1]).toMatchObject({ themes: ['dark'], closed: false, updates: 0, locales: [] })
            expect(server.requests.length).toBe(2)
            evidence(info, result); await control.restore()
        } finally { await control.dispose() }
    })

    test('discards the old path response after the current pinned card accepts system, including query/hash navigation', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark', language: 'en', quickCard: { startPinned: true } })
        const options = await general(context, extensionId), broad = await add(options, '127.0.0.1'), path = await add(options, '127.0.0.1/pages/next')
        await theme(broad, 'light'); await theme(path, 'system'); await save(options)
        const page = await openFixturePage(), control = await siteThemeOrder(page, extensionId)
        try {
            await page.emulateMedia({ colorScheme: 'light' }); await open(page)
            await control.holdPolicies(); await theme(broad, 'dark'); await save(options)
            await expect.poll(async () => (await control.state()).pendingPolicies.length).toBe(1)
            const id = (await control.state()).pendingPolicies[0]!
            await page.evaluate(() => history.pushState({}, '', '/pages/next?theme=dark#ignored'))
            await colors(quickHost(page), card(page), 'system', 'light')
            const count = (await control.state()).policies.length
            await page.evaluate(() => history.pushState({}, '', '/pages/next?theme=light#other'))
            await control.releasePolicy(id); await colors(quickHost(page), card(page), 'system', 'light')
            const result = await control.state()
            expect(result.opens[0]?.themes.at(-1)).toBe('system')
            expect(result.policies.length).toBe(count)
            expect(server.requests.length).toBe(1)
            evidence(info, result); await control.restore()
        } finally { await control.dispose() }
    })
})
