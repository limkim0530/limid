import type { Settings } from '@limid/contracts'
import type { StoredSync } from '@limid/contracts/sync'
import type { Locator, Page } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MemoryWebdav } from '../../src/test-utils/webdav'
import { expect, test as base } from './extension'
import { chooseSettingsDestination, chooseSettingsRadio } from './options-navigation'

export interface WebdavServer { dav: MemoryWebdav; address: string; close(): Promise<void> }
/** Returned from `dav.before`: cut the connection instead of answering. */
export const DROP = { status: 0 }

/** The unit tests' WebDAV server behind a real port. */
export async function startWebdavServer(): Promise<WebdavServer> {
    const dav = new MemoryWebdav()
    const server = createServer((request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        request.on('end', () => {
            const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value ?? '']))
            void dav.handle({ method: request.method ?? 'GET', path: request.url ?? '/', headers, body: Buffer.concat(chunks).toString('utf8') }).then((reply) => {
                if (reply.status === DROP.status) { request.socket.destroy(); return }
                response.writeHead(reply.status, reply.headers)
                response.end(reply.body)
            })
        })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    return {
        dav, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/dav`,
        close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections() }),
    }
}

export const test = base.extend<{ webdav: WebdavServer }>({
    // eslint-disable-next-line no-empty-pattern
    webdav: async ({}, use) => {
        const server = await startWebdavServer()
        await use(server)
        await server.close()
    },
})

export const stored = (page: Page) => page.evaluate(async () => (await chrome.storage.local.get<{ sync?: StoredSync }>('sync')).sync)
/** Chrome's own alarm, due now instead of in up to a day. */
export const due = (page: Page, name = 'sync') => page.evaluate((name) => chrome.alarms.create(name, { when: Date.now(), periodInMinutes: 30 }), name)
export async function runNow(page: Page, name = 'sync'): Promise<void> {
    const before = (await stored(page))?.syncedAt ?? 0
    await due(page, name)
    await expect.poll(async () => (await stored(page))?.syncedAt ?? 0).toBeGreaterThan(before)
}
export const settingsOf = (page: Page): Promise<Settings> => page.evaluate(async () => (await chrome.storage.local.get<{ settings: Settings }>('settings')).settings)
export const save = async (page: Page): Promise<void> => {
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}
export async function changeTheme(page: Page, theme: 'system' | 'light' | 'dark'): Promise<void> {
    await chooseSettingsDestination(page, 'appearance')
    await chooseSettingsRadio(page, 'Theme', theme)
    await save(page)
    await chooseSettingsDestination(page, 'data')
}

const words = {
    en: { setup: 'Set up sync', address: 'WebDAV address', user: 'User name', password: 'Password', connect: 'Connect and sync', now: 'Sync now', history: 'History' },
    'zh-CN': { setup: '设置同步', address: 'WebDAV 地址', user: '用户名', password: '密码', connect: '连接并同步', now: '立即同步', history: '历史记录' },
}
export type SyncLocale = keyof typeof words
export const syncSegment = (page: Page): Locator => page.locator('[data-backup-segment="sync"]')
export const syncResults = (page: Page): Locator => syncSegment(page).locator('[data-backup-results] li')
export const syncAlert = (page: Page): Locator => syncSegment(page).locator('p[role="alert"]')
export const syncNow = (page: Page, locale: SyncLocale = 'en'): Locator => syncSegment(page).getByRole('button', { name: words[locale].now, exact: true })

export async function fillConnection(page: Page, server: WebdavServer, { user = 'user', password = 'secret', history = false, locale = 'en' }: { user?: string; password?: string; history?: boolean; locale?: SyncLocale } = {}): Promise<void> {
    const segment = syncSegment(page), name = words[locale]
    const setup = segment.getByRole('button', { name: name.setup, exact: true })
    if (await setup.isVisible()) await setup.click()
    await segment.getByLabel(name.address, { exact: true }).fill(server.address)
    await segment.getByLabel(name.user, { exact: true }).fill(user)
    await segment.getByLabel(name.password, { exact: true }).fill(password)
    await segment.getByRole('checkbox', { name: name.history, exact: true }).setChecked(history)
}
export async function connect(page: Page, server: WebdavServer, options: Parameters<typeof fillConnection>[2] = {}): Promise<void> {
    await fillConnection(page, server, options)
    await syncSegment(page).getByRole('button', { name: words[options.locale ?? 'en'].connect, exact: true }).click()
    await expect(syncNow(page, options.locale)).toBeEnabled()
}
/** The button is only enabled again once the run is over. */
export async function sync(page: Page, locale: SyncLocale = 'en'): Promise<string[]> {
    await syncNow(page, locale).click()
    await expect(syncNow(page, locale)).toBeEnabled()
    return syncResults(page).allTextContents()
}
