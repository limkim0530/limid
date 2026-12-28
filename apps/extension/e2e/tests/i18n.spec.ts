import { agreeOnInstall } from '../fixtures/consent'
import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import { openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Page } from '@playwright/test'
import { chromium } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'

/**
 * Interface language. English is the default because Playwright's Chromium runs
 * with an en-US UI language and the stored language defaults to `auto`; every
 * other spec relies on that.
 */
async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'appearance')
    await expect(page.getByRole('combobox', { name: 'Interface language' })).toBeVisible()
    return page
}

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    return page
}

const html = (page: Page) => page.locator('html')

/** See site-rules.spec.ts: collapse the old selection on the margin first, or the next drag moves text instead. */
async function clearSelection(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
}

test.describe('interface language', () => {
    test('choosing 简体中文 previews on the settings page, and after Save the side panel, trigger and card follow', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await expect(html(options)).toHaveAttribute('lang', 'en')
        await expect(options).toHaveTitle('Limid Settings')
        const language = options.getByRole('combobox', { name: 'Interface language' })
        expect(await pageSelectOptions(language)).toEqual(['Follow browser', 'English', '简体中文'])

        await choosePageSelect(language, 'zh-CN')
        await expect(html(options)).toHaveAttribute('lang', 'zh-CN')
        await expect(options).toHaveTitle('Limid 设置')
        await expect(options.getByRole('heading', { name: '设置', exact: true })).toBeVisible()
        await expect(options.getByText('有未保存的更改')).toBeVisible()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: '界面语言' }))).toEqual(['跟随浏览器', 'English', '简体中文'])
        const save = options.getByRole('button', { name: '保存更改', exact: true })
        await save.click()
        await expect(save).toBeDisabled()
        await expect(options.locator('.save-state').filter({ hasText: /^已保存$/ })).toBeVisible()

        const panel = await openWorkspace(context, extensionId)
        await expect(panel.getByRole('textbox', { name: '原文' })).toBeVisible()
        await expect(html(panel)).toHaveAttribute('lang', 'zh-CN')
        await expect(panel).toHaveTitle('Limid 工作台')
        await expect(panel.getByRole('heading', { name: 'Limid' })).toBeVisible()
        await expect(panel.getByRole('button', { name: '翻译', exact: true })).toBeVisible()
        expect((await pageSelectOptions(panel.getByLabel('源语言')))[0]).toBe('自动检测')

        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(trigger(page)).toHaveAttribute('title', '翻译选中文本')
        await expect(page.locator('limid-trigger')).toHaveAttribute('lang', 'zh-CN')
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', 'zh-CN')
        await expect(card(page).getByRole('button', { name: '在侧边栏中打开' })).toBeVisible()
        await expect(card(page).getByRole('button', { name: '复制', exact: true })).toBeVisible()
    })

    test('an open card and the trigger switch language without a reload, and switch back', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Open in side panel' })).toBeVisible()

        const options = await openSettings(context, extensionId)
        await choosePageSelect(options.getByRole('combobox', { name: 'Interface language' }), 'zh-CN')
        await options.getByRole('button', { name: '保存更改', exact: true }).click()
        await expect(options.locator('.save-state').filter({ hasText: /^已保存$/ })).toBeVisible()
        await expect(card(page).getByRole('button', { name: '在侧边栏中打开' })).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Open in side panel' })).toHaveCount(0)

        await choosePageSelect(options.getByRole('combobox', { name: '界面语言' }), 'en')
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Open in side panel' })).toBeVisible()
        await page.keyboard.press('Escape')
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(trigger(page)).toHaveAttribute('title', 'Translate selection')
    })

    test('errors are localized by code and sub-code, and a stored language applies from the first load', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-401', language: 'zh-CN' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        const error = card(page).locator('.ai-card__error')
        await expect(error).toHaveAttribute('data-code', 'AUTH_INVALID')
        await expect(error).toContainText('API 密钥无效')
        await expect(error).toContainText('提供方拒绝了这个 API 密钥。')
        await expect(card(page).getByRole('button', { name: '重试', exact: true })).toBeVisible()

        const panel = await openWorkspace(context, extensionId)
        await expect(html(panel)).toHaveAttribute('lang', 'zh-CN')
        await panel.getByRole('textbox', { name: '原文' }).fill('Hello')
        await panel.getByRole('button', { name: '翻译', exact: true }).click()
        await expect(panel.getByRole('alert')).toHaveAttribute('data-code', 'AUTH_INVALID')
        await expect(panel.getByRole('alert')).toContainText('API 密钥无效')
        await expect(panel.getByRole('alert').getByRole('button', { name: '打开设置' })).toBeVisible()
    })

    test('the manifest is localized through _locales; page bundles carry no Options or Side Panel copy; permissions match the current contract', async ({ context, extensionId }) => {
        const inspector = await context.newPage()
        await inspector.goto(`chrome-extension://${extensionId}/manifest.json`)
        const manifest = JSON.parse(await inspector.locator('body').innerText()) as { name: string; short_name: string; default_locale: string; action: { default_title: string }; permissions: string[] }
        expect(manifest.default_locale).toBe('en')
        expect(manifest.name).toBe('__MSG_extensionName__')
        expect(manifest.short_name).toBe('Limid')
        expect(manifest.action.default_title).toBe('__MSG_actionTitle__')
        expect([...manifest.permissions].sort()).toEqual(['alarms', 'contextMenus', 'scripting', 'sidePanel', 'storage', 'webNavigation'])
        const expectedNames = { en: 'Limid - AI Selection Translator', zh_CN: 'Limid - AI 划词翻译' } as const
        for (const locale of ['en', 'zh_CN'] as const) {
            await inspector.goto(`chrome-extension://${extensionId}/_locales/${locale}/messages.json`)
            const messages = JSON.parse(await inspector.locator('body').innerText()) as Record<string, { message: string }>
            expect(messages.extensionName?.message).toBe(expectedNames[locale])
            expect(messages.extensionName!.message.length).toBeLessThanOrEqual(45)
            expect(Object.keys(messages).sort()).toEqual(['actionTitle', 'commandCaptureRegion', 'commandOpenPanel', 'commandTranslateSelection', 'extensionDescription', 'extensionName'])
        }
        // Chrome substitutes the manifest name from the browser language; the running extension reports the resolved value.
        await inspector.goto(`chrome-extension://${extensionId}/options.html`)
        expect(await inspector.evaluate(() => chrome.runtime.getManifest().name)).toBe(expectedNames.en)
        expect(await inspector.evaluate(() => chrome.runtime.getManifest().short_name)).toBe('Limid')

        const forbidden: Record<string, string[]> = {
            'content-scripts/content.js': ['Follow the system setting', '跟随系统设置', 'A little more clarity', '再清楚一点', 'Open in side panel', '在侧边栏中打开'],
            'quick-ui.js': ['Follow the system setting', '跟随系统设置', 'A little more clarity', '再清楚一点'],
            'background.js': ['Follow the system setting', 'Open in side panel', 'A little more clarity'],
        }
        // Fetched as UTF-8 from inside the extension: Chrome's plain-text view of a .js file has no charset and garbles CJK.
        const read = (file: string): Promise<string> => inspector.evaluate(async (path) => (await fetch(chrome.runtime.getURL(path))).text(), file)
        for (const [file, markers] of Object.entries(forbidden)) {
            const source = await read(file)
            expect(source.length).toBeGreaterThan(1000)
            for (const marker of markers) expect(source, `${file} must not contain ${marker}`).not.toContain(marker)
        }
        const kernel = await read('content-scripts/content.js')
        expect(kernel).toContain('翻译选中文本')
        expect(kernel).toContain('Translate selection')
        expect(await read('background.js')).toContain('识别区域文字')
    })

    test('with a Simplified Chinese browser, `auto` renders Chinese and an explicit English wins', async () => {
        const userDataDir = mkdtempSync(join(tmpdir(), 'limid-e2e-zh-'))
        const extensionDir = resolve(import.meta.dirname, '../../.output/chrome-mv3-e2e')
        const context = await chromium.launchPersistentContext(userDataDir, {
            channel: 'chromium',
            headless: true,
            locale: 'zh-CN',
            args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, '--lang=zh-CN'],
        })
        try {
            let [worker] = context.serviceWorkers()
            worker ??= await context.waitForEvent('serviceworker')
            const extensionId = worker.url().split('/')[2] ?? ''
            await agreeOnInstall(context)
            const options = await context.newPage()
            await options.goto(`chrome-extension://${extensionId}/options.html`)
            const uiLanguage = await options.evaluate(() => chrome.i18n.getUILanguage())
            // If the harness cannot switch Chrome's UI language, the rest of this test cannot say anything.
            test.skip(!uiLanguage.toLowerCase().startsWith('zh'), `chrome.i18n.getUILanguage() is ${uiLanguage}; the UI language does not follow --lang here`)
            await expect(options.getByRole('button', { name: '添加提供方', exact: true })).toBeVisible()
            await expect(html(options)).toHaveAttribute('lang', 'zh-CN')
            expect(await options.evaluate(() => chrome.runtime.getManifest().name)).toBe('Limid - AI 划词翻译')
            expect(await options.evaluate(() => chrome.runtime.getManifest().description)).toBe('在任意网页上划选文本，用你自己的 AI 提供方翻译。')
            await openGeneralGroup(options, 'appearance')
            await choosePageSelect(options.getByRole('combobox', { name: '界面语言' }), 'en')
            await expect(options.getByRole('combobox', { name: 'Interface language' })).toBeVisible()
            await expect(options.getByRole('button', { name: 'Save changes', exact: true })).toBeVisible()
            await expect(html(options)).toHaveAttribute('lang', 'en')
        } finally {
            await context.close()
            const cleanupTarget = resolve(userDataDir)
            if (cleanupTarget.startsWith(resolve(tmpdir()) + sep) && basename(cleanupTarget).startsWith('limid-e2e-zh-')) rmSync(cleanupTarget, { recursive: true, force: true })
        }
    })
})
