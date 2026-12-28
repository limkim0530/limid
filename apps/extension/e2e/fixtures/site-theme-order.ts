import { expect, type Page } from '@playwright/test'
import type { QuickUiApi, QuickUiHandle, QuickUiOpenOptions } from '../../src/features/quick-translation/quick-ui-api'

export interface SiteThemeOrderEvidence {
    opens: { id: number; initialTheme: string; text: string; themes: string[]; locales: string[]; updates: number; closed: boolean; closes: number }[]
    policies: { id: number; path?: string; reply: unknown; delivered: boolean }[]
    pendingOpens: number[]
    pendingPolicies: number[]
}

/** Injected only by CDP into this extension's isolated world. No production entrypoint imports it. */
async function installOrder(extensionId: string): Promise<void> {
    if (chrome.runtime.id !== extensionId) throw new Error('Unexpected extension world')
    const scope = globalThis as unknown as { __limidQuickUi__: QuickUiApi; __limidE2E_SiteThemeOrder?: unknown }
    if (scope.__limidE2E_SiteThemeOrder) throw new Error('Theme order control already installed')
    // Load the real bundle without mounting a card or creating a translation client.
    await import(chrome.runtime.getURL('/quick-ui.js'))
    const api = scope.__limidQuickUi__, nativeOpen = Reflect.get(api, 'open'), nativeSend = chrome.runtime.sendMessage
    const opens: SiteThemeOrderEvidence['opens'] = [], policies: SiteThemeOrderEvidence['policies'] = []
    const pendingOpens = new Map<number, () => void>(), pendingPolicies = new Map<number, () => void>()
    let armedOpens = 0, armedPolicies = 0, reservedOpens = 0, reservedPolicies = 0, restored = false
    const wrappedOpen = async (options: QuickUiOpenOptions): Promise<QuickUiHandle> => {
        const held = armedOpens > 0
        if (held) { armedOpens -= 1; reservedOpens += 1 }
        if (opens.length >= 32) throw new Error('Open evidence limit')
        const record = { id: opens.length + 1, initialTheme: options.theme, text: options.selection.text, themes: [] as string[], locales: [] as string[], updates: 0, closed: false, closes: 0 }
        opens.push(record)
        const handle = await nativeOpen.call(api, { ...options, onClose: () => { record.closed = true; options.onClose() } })
        const wrapped: QuickUiHandle = {
            ...handle,
            close() { if (!restored) record.closes += 1; handle.close() },
            setTheme(theme) { if (!restored) record.themes.push(theme); handle.setTheme(theme) },
            setLocale(locale) { if (!restored) record.locales.push(locale); handle.setLocale(locale) },
            update(content) { if (!restored) record.updates += 1; return handle.update(content) },
        }
        if (held) {
            reservedOpens -= 1
            if (!restored) await new Promise<void>(resolve => { pendingOpens.set(record.id, resolve) })
        }
        return wrapped
    }
    const wrappedSend = ((...args: unknown[]) => {
        const actual = Reflect.apply(nativeSend, chrome.runtime, args) as unknown
        const request = args[0] as { type?: string; payload?: { path?: string } } | undefined
        if (restored || request?.type !== 'site-policy.get') return actual
        if (policies.length >= 64) throw new Error('Policy evidence limit')
        const held = armedPolicies > 0
        if (held) { armedPolicies -= 1; reservedPolicies += 1 }
        const record = { id: policies.length + 1, ...(request.payload?.path === undefined ? {} : { path: request.payload.path }), reply: undefined as unknown, delivered: false }
        policies.push(record)
        return Promise.resolve(actual).then(async reply => {
            record.reply = structuredClone(reply)
            if (held) {
                reservedPolicies -= 1
                if (!restored) await new Promise<void>(resolve => { pendingPolicies.set(record.id, resolve) })
            }
            record.delivered = true
            return reply
        })
    }) as typeof chrome.runtime.sendMessage
    const release = (pending: Map<number, () => void>, id: number): void => {
        const resolve = pending.get(id)
        if (!resolve) throw new Error('Unknown held result')
        pending.delete(id); resolve()
    }
    scope.__limidE2E_SiteThemeOrder = {
        holdOpens(count = 1) {
            if (count < 1 || count + armedOpens + reservedOpens + pendingOpens.size > 4) throw new Error('Open hold limit')
            armedOpens += count
        },
        holdPolicies(count = 1) {
            if (count < 1 || count + armedPolicies + reservedPolicies + pendingPolicies.size > 4) throw new Error('Policy hold limit')
            armedPolicies += count
        },
        releaseOpen: (id: number) => release(pendingOpens, id),
        releasePolicy: (id: number) => release(pendingPolicies, id),
        state(): SiteThemeOrderEvidence { return structuredClone({ opens, policies, pendingOpens: [...pendingOpens.keys()], pendingPolicies: [...pendingPolicies.keys()] }) },
        restore() {
            restored = true; armedOpens = 0; armedPolicies = 0
            for (const resolve of pendingOpens.values()) resolve()
            for (const resolve of pendingPolicies.values()) resolve()
            pendingOpens.clear(); pendingPolicies.clear()
            api.open = nativeOpen; chrome.runtime.sendMessage = nativeSend
            delete scope.__limidE2E_SiteThemeOrder
            return { openRestored: api.open === nativeOpen, sendRestored: chrome.runtime.sendMessage === nativeSend, pending: pendingOpens.size + pendingPolicies.size, absent: !scope.__limidE2E_SiteThemeOrder }
        },
    }
    api.open = wrappedOpen; chrome.runtime.sendMessage = wrappedSend
}

export async function siteThemeOrder(page: Page, extensionId: string) {
    const inspector = await page.context().newCDPSession(page), worlds: { id: number }[] = []
    inspector.on('Runtime.executionContextCreated', (event: { context: { id: number } }) => { worlds.push(event.context) })
    await inspector.send('Runtime.enable')
    let contextId: number | undefined
    await expect.poll(async () => {
        for (const world of worlds) {
            const value = await inspector.send('Runtime.evaluate', { expression: 'globalThis.chrome?.runtime?.id', contextId: world.id, returnByValue: true }) as { result: { value?: unknown } }
            if (value.result.value === extensionId) { contextId = world.id; return true }
        }
        return false
    }).toBe(true)
    if (contextId === undefined) throw new Error('Extension isolated world not found')
    const worldId = contextId
    const evaluate = async <T>(expression: string): Promise<T> => {
        const result = await inspector.send('Runtime.evaluate', { expression, contextId: worldId, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: unknown }
        if (result.exceptionDetails) throw new Error('Isolated theme order control failed: ' + JSON.stringify(result.exceptionDetails))
        return result.result.value as T
    }
    await evaluate('(' + installOrder.toString() + ')(' + JSON.stringify(extensionId) + ')')
    const call = <T>(method: string, args: unknown[] = []) => evaluate<T>('globalThis.__limidE2E_SiteThemeOrder.' + method + '(...' + JSON.stringify(args) + ')')
    let restored = false
    return {
        holdOpens: (count = 1) => call<undefined>('holdOpens', [count]),
        holdPolicies: (count = 1) => call<undefined>('holdPolicies', [count]),
        releaseOpen: (id: number) => call<undefined>('releaseOpen', [id]),
        releasePolicy: (id: number) => call<undefined>('releasePolicy', [id]),
        state: () => call<SiteThemeOrderEvidence>('state'),
        async restore() {
            if (restored) return
            expect(await call('restore')).toEqual({ openRestored: true, sendRestored: true, pending: 0, absent: true })
            restored = true
        },
        async dispose() {
            if (!page.isClosed()) { if (!restored) await this.restore(); await page.close() }
            try { await inspector.detach() } catch { /* this fixture document has closed */ }
        },
    }
}
