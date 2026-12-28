import { readPageControlOptions } from '../../test-utils/page-controls'
import type { RemoteCatalogSnapshot } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import type { CatalogClient } from '../../platform/chrome/runtime/catalog-client'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import { TEST_CATALOG, TEST_PACKAGED_CATALOG } from '../../test-utils/fakes'
import { CatalogSection } from './CatalogSection'
import { GenerationPreferencesFields } from '../providers/GenerationPreferencesFields'
import { useCatalog, type CatalogState, type UseCatalogOptions } from './use-catalog'

/** A models.dev-shaped payload with one Kimi model (toggle) and one GLM model (effort ladder). */
const MODELS_DEV_JSON = {
    moonshotai: { models: { 'kimi-k2.6': { id: 'kimi-k2.6', reasoning: true, reasoning_options: [{ type: 'toggle' }], temperature: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { output: 262144 } } } },
    zhipuai: { models: { 'glm-5.3': { id: 'glm-5.3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], temperature: true, modalities: { output: ['text'] }, limit: { output: 131072 } } } },
}

function fakeClient(initial?: RemoteCatalogSnapshot) {
    const state: { stored: RemoteCatalogSnapshot | undefined; saves: RemoteCatalogSnapshot[]; failSave?: RequestError } = { stored: initial, saves: [] }
    const client: CatalogClient = {
        load: () => Promise.resolve(state.stored),
        save: (snapshot) => {
            if (state.failSave) return Promise.reject(state.failSave)
            state.saves.push(snapshot)
            state.stored = snapshot
            return Promise.resolve(snapshot)
        },
        clear: () => { state.stored = undefined; return Promise.resolve(undefined) },
    }
    return { client, state }
}

function fakeFetch(responses: (() => Response)[]) {
    const calls: { url: string; headers: Record<string, string> }[] = []
    const fetch = (async (input: string | URL, init?: RequestInit) => {
        calls.push({ url: String(input), headers: (init?.headers as Record<string, string>) ?? {} })
        const next = responses.shift()
        if (!next) throw new TypeError('offline')
        return next()
    }) as typeof globalThis.fetch
    return { fetch, calls }
}

function Harness({ client, options, packaged = TEST_PACKAGED_CATALOG, modelId = 'glm-5.3', locale = 'en' }: { client: CatalogClient; options: UseCatalogOptions; packaged?: RemoteCatalogSnapshot; modelId?: string; locale?: 'en' | 'zh-CN' }) {
    const catalog = useCatalog(client, options)
    return (
        <LocaleProvider locale={locale}>
            <CatalogSection catalog={catalog} packaged={packaged} />
            <GenerationPreferencesFields protocol="openai-chat" modelId={modelId} catalogs={{ packaged, refreshed: catalog.snapshot }} value={{ reasoning: { mode: 'effort', value: 'max' } }} onChange={() => undefined} />
        </LocaleProvider>
    )
}

let root: Root
let element: HTMLDivElement

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

const status = (): string => element.querySelector('[data-catalog-state]')?.textContent ?? ''
const button = (text: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((item) => item.textContent === text)
    if (!found) throw new Error(`button ${text} missing`)
    return found
}
const click = async (text: string): Promise<void> => {
    await act(async () => { button(text).click() })
    await act(async () => { await Promise.resolve() })
}
const reasoningOptions = (): string[] => readPageControlOptions(element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Reasoning"]')!)
const now = () => new Date('2026-09-19T08:00:00.000Z')

describe('CatalogSection + useCatalog', () => {
    it('keeps both entries disabled while the confirmed cache is being reread and respects live canStart at a stale DOM entry', async () => {
        let canStart = true
        const refresh = vi.fn(async () => undefined), clear = vi.fn(async () => undefined)
        const catalog: CatalogState = { snapshot: TEST_CATALOG, loaded: false, busy: false, notice: undefined, failure: undefined, refresh, clear, invalidate: vi.fn(), reload: vi.fn() }
        const render = () => root.render(<LocaleProvider locale="en"><CatalogSection catalog={catalog} packaged={TEST_PACKAGED_CATALOG} canStart={() => canStart} /></LocaleProvider>)
        await act(async () => { render() })
        expect(button('Refresh').disabled).toBe(true)
        expect(button('Clear').disabled).toBe(true)
        expect(status()).toContain('2 models')
        catalog.loaded = true
        await act(async () => { render() })
        expect(button('Refresh').disabled).toBe(false)
        expect(button('Clear').disabled).toBe(false)
        canStart = false
        await click('Refresh')
        await click('Clear')
        expect(refresh).not.toHaveBeenCalled()
        expect(clear).not.toHaveBeenCalled()
    })
    it('refresh downloads, maps and stores the catalog; the model controls update at once; a second refresh with 304 keeps the store', async () => {
        const { client, state } = fakeClient()
        const { fetch, calls } = fakeFetch([
            () => new Response(JSON.stringify(MODELS_DEV_JSON), { status: 200, headers: { etag: '"v1"' } }),
            () => new Response(null, { status: 304 }),
        ])
        await act(async () => { root.render(<Harness client={client} options={{ fetch, now }} />) })
        expect(status()).toBe('Remote: not fetched')
        expect(element.textContent).toContain('Built-in: catalog 2026-09-09')
        expect(reasoningOptions()).toEqual(['Provider default'])
        expect(element.textContent).toContain('Refresh the model catalog or customize the profile.')

        await click('Refresh')
        expect(status()).toBe('Remote: models.dev 2026-09-19 · 2 models')
        expect(element.querySelector('[role="status"].notice')?.textContent).toBe('Catalog updated.')
        expect(state.saves).toHaveLength(1)
        expect(state.saves[0]?.etag).toBe('"v1"')
        expect(state.saves[0]?.catalog.entries.map((entry) => entry.modelPattern)).toEqual(['kimi-k2.6', 'glm-5.3'])
        expect(reasoningOptions()).toEqual(['Provider default', 'low', 'high', 'max'])
        expect(element.querySelector<HTMLInputElement>('input[max="131072"]')?.value).toBe('')

        await click('Refresh')
        expect(calls[1]?.headers['if-none-match']).toBe('"v1"')
        expect(element.querySelector('[role="status"].notice')?.textContent).toBe('Already up to date.')
        expect(state.saves).toHaveLength(1)
        expect(status()).toBe('Remote: models.dev 2026-09-19 · 2 models')
    })

    it('a malformed download is reported as catalog-invalid and nothing is stored; a network failure is worded by code', async () => {
        const { client, state } = fakeClient()
        const { fetch } = fakeFetch([
            () => new Response(JSON.stringify({ unrelated: true }), { status: 200 }),
        ])
        await act(async () => { root.render(<Harness client={client} options={{ fetch, now }} locale="zh-CN" />) })
        await click('刷新')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('无法读取远程目录，其格式可能已更改。')
        expect(state.saves).toHaveLength(0)
        expect(status()).toBe('远程：未拉取')
        // The fake has no more responses: the next call throws like an offline browser.
        await click('刷新')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('无法连接到提供方，请检查网络连接和权限。')
    })

    it('a worker rejection surfaces its sub-code, and clear removes the catalog and resets the model controls with a warning', async () => {
        const { client, state } = fakeClient(TEST_CATALOG)
        state.failSave = new RequestError({ code: 'CONFIG_INVALID', message: 'nope', retryable: false, reason: 'catalog-invalid' })
        const { fetch } = fakeFetch([() => new Response(JSON.stringify(MODELS_DEV_JSON), { status: 200 })])
        await act(async () => { root.render(<Harness client={client} options={{ fetch, now }} />) })
        expect(status()).toBe('Remote: models.dev 2026-09-19 · 2 models')
        expect(reasoningOptions()).toEqual(['Provider default', 'low', 'high', 'max'])
        await click('Refresh')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('The remote catalog could not be read; its format may have changed.')

        await click('Clear')
        expect(status()).toBe('Remote: not fetched')
        expect(element.querySelector('[role="status"].notice')?.textContent).toBe('Catalog cleared.')
        expect(state.stored).toBeUndefined()
        expect(reasoningOptions()).toEqual(['Provider default'])
        expect(Array.from(element.querySelectorAll('[role="status"]')).some((item) => (item.textContent ?? '').includes('provider default is used'))).toBe(true)
        expect(Array.from(element.querySelectorAll('button')).map((item) => item.textContent)).not.toContain('Clear')
    })

    it('a refresh replaces the older packaged entry of the same model, and clear returns to it', async () => {
        const glm = TEST_CATALOG.catalog.entries[0]!
        const packaged: RemoteCatalogSnapshot = { ...TEST_PACKAGED_CATALOG, catalog: { ...TEST_PACKAGED_CATALOG.catalog, entries: [{ ...glm, reasoning: { kind: 'effort', values: ['high', 'max'], canDisable: false } }] } }
        const { client } = fakeClient()
        const { fetch } = fakeFetch([() => new Response(JSON.stringify(MODELS_DEV_JSON), { status: 200 })])
        await act(async () => { root.render(<Harness client={client} options={{ fetch, now }} packaged={packaged} />) })
        expect(reasoningOptions()).toEqual(['Provider default', 'high', 'max'])
        await click('Refresh')
        expect(reasoningOptions()).toEqual(['Provider default', 'low', 'high', 'max'])
        await click('Clear')
        expect(reasoningOptions()).toEqual(['Provider default', 'high', 'max'])
        expect(element.textContent).toContain('Built-in: catalog 2026-09-09')
    })

    it.each([['en', 'Built-in: could not be read. Reopen Settings to try again.'], ['zh-CN', '内置：读取失败，请重新打开设置页']] as const)('says when the packaged catalog could not be read (%s)', async (locale, text) => {
        const catalog: CatalogState = { snapshot: undefined, loaded: true, busy: false, notice: undefined, failure: undefined, refresh: vi.fn(), clear: vi.fn(), invalidate: vi.fn(), reload: vi.fn() }
        await act(async () => { root.render(<LocaleProvider locale={locale}><CatalogSection catalog={catalog} packaged={undefined} /></LocaleProvider>) })
        expect(element.textContent).toContain(text)
    })
})
