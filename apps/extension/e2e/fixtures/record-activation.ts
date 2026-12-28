import { expect, type Page } from '@playwright/test'

interface ReadCall {
    type: string
    held: boolean
    ready: boolean
    released: boolean
    reply?: unknown
    error?: unknown
    resolve?: (reply: unknown) => void
    reject?: (error: unknown) => void
}
interface RecordControl {
    holding: boolean
    watching: boolean
    calls: ReadCall[]
    events: { type: string; trusted: boolean; visibility: string }[]
    statuses: number
    emptyStates: number
    busyStates: number
    restore(): void
}
type RecordWindow = Window & { __limidE2ERecords: RecordControl }

/** Hold actual database replies in this page's client; no production seam or synthetic activation event. */
export async function observeRecordActivation(page: Page, kind: 'history' | 'vocabulary') {
    await page.evaluate(kind => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime)
        const state: RecordControl = {
            holding: false, watching: false, calls: [], events: [], statuses: 0, emptyStates: 0, busyStates: 0,
            restore: () => {
                chrome.runtime.sendMessage = send
                observer.disconnect()
                window.removeEventListener('focus', activated)
                document.removeEventListener('visibilitychange', activated)
                for (const call of state.calls) {
                    if (!call.held || call.released) continue
                    call.released = true
                    if (call.ready) { if (call.error !== undefined) call.reject?.(call.error); else call.resolve?.(call.reply) }
                }
            },
        }
        Object.assign(window, { __limidE2ERecords: state })
        chrome.runtime.sendMessage = (request: unknown) => {
            const pending: Promise<unknown> = send(request)
            if (!request || typeof request !== 'object' || !('type' in request)
                || request.type !== kind + '.list' && request.type !== (kind === 'history' ? 'history.stats' : 'vocabulary.stats')) return pending
            const call: ReadCall = { type: String(request.type), held: state.holding, ready: false, released: !state.holding }
            state.calls.push(call)
            void pending.then(reply => { call.ready = true; call.reply = reply; if (call.held && call.released) call.resolve?.(reply) }, (error: unknown) => {
                call.ready = true; call.error = error; if (call.held && call.released) call.reject?.(error)
            })
            return call.held ? new Promise<unknown>((resolve, reject) => { call.resolve = resolve; call.reject = reject }) : pending
        }
        function activated(event: Event): void {
            if (state.watching) state.events.push({ type: event.type, trusted: event.isTrusted, visibility: document.visibilityState })
        }
        window.addEventListener('focus', activated)
        document.addEventListener('visibilitychange', activated)
        const observer = new MutationObserver(records => {
            if (!state.watching) return
            for (const record of records) {
                if (record.type === 'attributes' && record.target instanceof Element && record.target.matches('.' + kind + '-panel[aria-busy="true"]')) state.busyStates += 1
                for (const added of record.addedNodes) {
                    if (!(added instanceof Element)) continue
                    if (added.matches('.record-status') || added.querySelector('.record-status')) state.statuses += 1
                    if (added.matches('.empty-inline') || added.querySelector('.empty-inline')) state.emptyStates += 1
                }
            }
        })
        observer.observe(document.querySelector('.' + kind + '-panel')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    }, kind)
    return {
        async hold() {
            await page.evaluate(() => {
                const state = (window as unknown as RecordWindow).__limidE2ERecords
                state.holding = true; state.watching = true
                state.calls = []; state.events = []; state.statuses = 0; state.emptyStates = 0; state.busyStates = 0
            })
        },
        async snapshot() {
            return page.evaluate(() => {
                const state = (window as unknown as RecordWindow).__limidE2ERecords
                return { calls: state.calls.map(call => ({ type: call.type, ready: call.ready, held: call.held, released: call.released })), events: state.events, statuses: state.statuses, emptyStates: state.emptyStates, busyStates: state.busyStates }
            })
        },
        async waitHeld() {
            await expect.poll(() => page.evaluate(() => {
                const pending = (window as unknown as RecordWindow).__limidE2ERecords.calls.filter(call => call.held && !call.released)
                return pending.length === 2 && pending.every(call => call.ready)
            })).toBe(true)
        },
        async release(failList = false) {
            await page.evaluate(failList => {
                const state = (window as unknown as RecordWindow).__limidE2ERecords
                state.holding = false
                for (const call of state.calls) {
                    if (!call.held || call.released || !call.ready) continue
                    call.released = true
                    if (failList && call.type.endsWith('.list')) call.reject?.(new Error('Controlled activation read failure'))
                    else if (call.error !== undefined) call.reject?.(call.error)
                    else call.resolve?.(call.reply)
                }
            }, failList)
            // Observe two actual paints after releasing the already completed database replies.
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        },
        async restore() { await page.evaluate(() => { (window as unknown as RecordWindow).__limidE2ERecords.restore() }) },
    }
}
