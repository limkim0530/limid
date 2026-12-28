import type { Page, TestInfo } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { installBfcacheObserver, type BfcacheDocumentObserver, type BfcacheSnapshot } from './bfcache-observer'

export interface BfcachePageObserver {
    snapshot(): Promise<BfcacheSnapshot>
    dispose(): Promise<void>
}

function requireSnapshot(value: unknown): asserts value is BfcacheSnapshot {
    if (!value || typeof value !== 'object') throw new Error('Cache observer is missing from the current document')
    const snapshot = value as Partial<BfcacheSnapshot>
    if (snapshot.status !== 'current' || typeof snapshot.token !== 'string' || !snapshot.token
        || typeof snapshot.url !== 'string' || !Number.isFinite(snapshot.timeOrigin) || snapshot.timeOrigin! <= 0
        || !Array.isArray(snapshot.events) || snapshot.events.length > 16 || !Number.isSafeInteger(snapshot.total) || snapshot.total! < 0
        || !Number.isSafeInteger(snapshot.dropped) || snapshot.dropped! < 0 || snapshot.total !== snapshot.dropped! + snapshot.events.length) {
        throw new Error('Original cache document is unavailable or its observer data is invalid')
    }
    for (const [index, event] of snapshot.events.entries()) {
        if (!event || (event.type !== 'pageshow' && event.type !== 'pagehide') || typeof event.persisted !== 'boolean' || typeof event.trusted !== 'boolean'
            || !Number.isFinite(event.now) || event.now < 0 || event.seq !== snapshot.dropped! + index + 1) throw new Error('Invalid cache transition data')
    }
}

/** This helper owns exactly one Page, including any documents frozen in that Page's bfcache. */
export async function observeBfcachePage(page: Page, urls: readonly [string, string]): Promise<BfcachePageObserver> {
    if (page.isClosed() || urls[0] === urls[1] || urls.some(url => !/^https?:$/.test(new URL(url).protocol))) throw new Error('Cache observation requires one live Page and two distinct HTTP(S) URLs')
    const key = '__bfcache_' + randomUUID().replaceAll('-', '')
    let closed = false, disposing: Promise<void> | undefined
    const onClosed = (): void => { closed = true }
    page.on('close', onClosed)
    const dispose = (): Promise<void> => {
        disposing ??= (async () => {
            page.off('close', onClosed)
            try {
                if (!page.isClosed()) await page.evaluate(key => { (Reflect.get(window, key) as BfcacheDocumentObserver | undefined)?.dispose() }, key)
            } finally { if (!page.isClosed()) await page.close() }
        })()
        return disposing
    }
    try {
        await page.addInitScript(installBfcacheObserver, { key, urls })
        if (closed) throw new Error('Cache Page closed during observer installation')
    } catch (error) { await dispose().catch(() => undefined); throw error }
    return {
        async snapshot() {
            if (closed || disposing || page.isClosed()) throw new Error('Cache Page observer is closed')
            const value: unknown = await page.evaluate(key => (Reflect.get(window, key) as BfcacheDocumentObserver | undefined)?.read() ?? null, key)
            if (closed || disposing || page.isClosed()) throw new Error('Cache Page closed during observation')
            requireSnapshot(value)
            if (!urls.includes(value.url) || value.url !== page.url()) throw new Error('Cache snapshot does not belong to the expected current Page URL')
            return value
        },
        dispose,
    }
}

export function assertBfcacheInitial(snapshot: BfcacheSnapshot): void {
    requireSnapshot(snapshot)
    if (snapshot.total !== 1 || snapshot.dropped !== 0 || snapshot.events[0]?.type !== 'pageshow' || snapshot.events[0].persisted || !snapshot.events[0].trusted) {
        throw new Error('Cache document has no trusted initial non-persisted pageshow')
    }
}

/** A fresh reload or an earlier round of events can never satisfy this assertion. */
export function assertBfcacheRestored(before: BfcacheSnapshot, after: BfcacheSnapshot): void {
    requireSnapshot(before); requireSnapshot(after)
    if (before.token !== after.token || before.timeOrigin !== after.timeOrigin || before.url !== after.url) throw new Error('Browser did not restore the original cache document')
    if (before.events.at(-1)?.type !== 'pageshow' || after.total !== before.total + 2) throw new Error('Cache transitions do not belong to this exact history round')
    const [hide, show] = after.events.slice(-2)
    if (hide?.type !== 'pagehide' || show?.type !== 'pageshow' || !hide.persisted || !show.persisted || !hide.trusted || !show.trusted) {
        throw new Error('Browser did not emit trusted persisted pagehide and pageshow for this round')
    }
    for (const event of before.events) {
        const retained = after.events.find(candidate => candidate.seq === event.seq)
        if (retained && JSON.stringify(retained) !== JSON.stringify(event)) throw new Error('Original cache transition evidence changed')
    }
}

export function encodeBfcacheReport(report: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(report, null, 2) + '\n')
    if (body.byteLength > 64 * 1024) throw new Error('Cache report exceeds the 64 KiB limit')
    return body
}

export async function attachBfcacheReport(testInfo: TestInfo, report: unknown): Promise<void> {
    const body = encodeBfcacheReport(report)
    await writeFile(testInfo.outputPath('bfcache.json'), body)
    await testInfo.attach('native-bfcache', { body, contentType: 'application/json' })
}
