import type { Worker } from '@playwright/test'
import { expect } from '../fixtures/extension'
import { nativeFrameTarget } from '../fixtures/frame-context'
import { test } from '../fixtures/frame-test'

type Target = Awaited<ReturnType<typeof nativeFrameTarget>>
async function currentDocument(worker: Worker, target: Target) {
    return worker.evaluate(async target => chrome.webNavigation.getFrame({ tabId: target.tabId, frameId: target.frameId, documentId: target.documentId }), target)
}
async function rootCount(worker: Worker, url: string): Promise<number> {
    return worker.evaluate(async url => {
        let count = 0
        for (const tab of await chrome.tabs.query({})) {
            if (tab.id === undefined) continue
            count += (await chrome.webNavigation.getAllFrames({ tabId: tab.id }))?.filter(row => row.frameId === 0 && row.url === url && row.documentLifecycle === 'active').length ?? 0
        }
        return count
    }, url)
}

test.describe('shared native frame identity', () => {
    test('returns the exact unique root and child using current native metadata', async ({ framePage, serviceWorker }) => {
        const page = await framePage.open(), child = framePage.frame(page, 'same')
        const root = await nativeFrameTarget(serviceWorker, page, page.mainFrame())
        const target = await nativeFrameTarget(serviceWorker, page, child)
        expect(root.frameId).toBe(0); expect(target.frameId).toBeGreaterThan(0)
        expect(target.tabId).toBe(root.tabId); expect(target.windowId).toBe(root.windowId)
        expect(target.documentId).not.toBe(root.documentId)
        expect(await currentDocument(serviceWorker, root)).toMatchObject({ documentId: root.documentId, url: page.url(), documentLifecycle: 'active' })
        expect(await currentDocument(serviceWorker, target)).toMatchObject({ documentId: target.documentId, url: child.url(), documentLifecycle: 'active' })
    })
    test('refuses both same-URL pages and recovers after the duplicate is closed', async ({ framePage, serviceWorker }) => {
        const first = await framePage.open(), second = await framePage.open()
        await expect.poll(() => rootCount(serviceWorker, first.url())).toBe(2)
        await expect(nativeFrameTarget(serviceWorker, first, first.mainFrame())).rejects.toThrow('exactly one active native root')
        await expect(nativeFrameTarget(serviceWorker, second, framePage.frame(second, 'same'))).rejects.toThrow('exactly one active native root')
        await second.close()
        await expect.poll(() => rootCount(serviceWorker, first.url())).toBe(1)
        const restored = await nativeFrameTarget(serviceWorker, first, framePage.frame(first, 'same'))
        expect(await currentDocument(serviceWorker, restored)).toMatchObject({ documentId: restored.documentId, url: framePage.origin + '/same', documentLifecycle: 'active' })
    })
    test('does not infer a Page from a target present under only one duplicate root', async ({ framePage, context, serviceWorker }) => {
        const first = await framePage.open(), second = await context.newPage()
        await second.route(framePage.url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Duplicate root without child</title><p>No child frame</p>' }))
        await second.goto(framePage.url)
        await expect.poll(() => rootCount(serviceWorker, first.url())).toBe(2)
        expect(second.frames()).toHaveLength(1)
        await expect(nativeFrameTarget(serviceWorker, first, framePage.frame(first, 'same'))).rejects.toThrow('exactly one active native root')
    })
    test('a same-URL root reload produces a fresh native root and child document', async ({ framePage, serviceWorker }) => {
        const page = await framePage.open()
        const root = await nativeFrameTarget(serviceWorker, page, page.mainFrame())
        const child = await nativeFrameTarget(serviceWorker, page, framePage.frame(page, 'same'))
        await page.reload()
        const nextRoot = await nativeFrameTarget(serviceWorker, page, page.mainFrame())
        const nextChild = await nativeFrameTarget(serviceWorker, page, framePage.frame(page, 'same'))
        expect(nextRoot.tabId).toBe(root.tabId); expect(nextRoot.documentId).not.toBe(root.documentId)
        expect(nextChild.documentId).not.toBe(child.documentId)
        expect(await currentDocument(serviceWorker, nextRoot)).toMatchObject({ documentId: nextRoot.documentId, url: page.url(), documentLifecycle: 'active' })
        expect(await currentDocument(serviceWorker, nextChild)).toMatchObject({ documentId: nextChild.documentId, url: framePage.origin + '/same', documentLifecycle: 'active' })
    })
    test('same-URL child navigation keeps the root and obtains a fresh current child identity', async ({ framePage, serviceWorker }) => {
        const page = await framePage.open(), child = framePage.frame(page, 'same')
        const root = await nativeFrameTarget(serviceWorker, page, page.mainFrame())
        const before = await nativeFrameTarget(serviceWorker, page, child)
        await child.goto(child.url())
        const after = await nativeFrameTarget(serviceWorker, page, child)
        expect(after.tabId).toBe(before.tabId); expect(after.documentId).not.toBe(before.documentId)
        expect(await nativeFrameTarget(serviceWorker, page, page.mainFrame())).toEqual(root)
        expect(await currentDocument(serviceWorker, after)).toMatchObject({ documentId: after.documentId, url: child.url(), documentLifecycle: 'active' })
    })
    test('rejects a foreign or detached Frame without returning a guessed target', async ({ framePage, context, serviceWorker }) => {
        const page = await framePage.open(), child = framePage.frame(page, 'same')
        const other = await context.newPage(); await other.goto(framePage.origin + '/other')
        await expect(nativeFrameTarget(serviceWorker, other, child)).rejects.toThrow('Page or Frame')
        await page.locator('#same').evaluate(element => { element.remove() })
        await expect.poll(() => child.isDetached()).toBe(true)
        await expect(nativeFrameTarget(serviceWorker, page, child)).rejects.toThrow('Page or Frame')
    })
})
