import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadContextualLookupUi } from './load-contextual-lookup-ui'
import { useContextualLookupUi } from './use-contextual-lookup-ui'
import { mountContextualLookupUi } from './mount-contextual-lookup-ui'
import type { ContextualLookupUiApi, ContextualLookupUiContext, ContextualLookupUiHandle } from './contextual-lookup-ui-api'

vi.mock('./load-contextual-lookup-ui', () => ({ loadContextualLookupUi: vi.fn() }))
let root: Root, container: HTMLDivElement, slot: HTMLDivElement, field: HTMLTextAreaElement
const handle = (): ContextualLookupUiHandle => ({ update: vi.fn(), cancelPending: vi.fn(), retire: vi.fn() })
const options = (owner: object): Extract<ContextualLookupUiContext, { mode: 'panel' }> => ({ mode: 'panel', owner, locale: 'en', field, current: () => true, canQuery: () => true,
    automatic: { get: () => false, capture: vi.fn() } })
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    container = document.createElement('div'); slot = document.createElement('div'); field = document.createElement('textarea')
    document.body.append(container, slot, field); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren() })
async function harness(context: ContextualLookupUiContext, strict = false) {
    const slotRef = { current: slot }
    function Harness({ value }: { value: ContextualLookupUiContext | undefined }) {
        const ui = useContextualLookupUi(value, slotRef)
        return <button type="button" data-phase={ui.phase} data-retrying={ui.retrying} onClick={ui.retry}>{ui.phase === 2 ? 'Retry' : 'Controls'}</button>
    }
    const render = async (value: ContextualLookupUiContext | undefined) => { await act(async () => root.render(strict ? <StrictMode><Harness value={value} /></StrictMode> : <Harness value={value} />)) }
    await render(context)
    return render
}
describe('contextual bridge load ownership', () => {
    it('failed result loading and explicit retry recover only a manual selection, preserving focus and result text', async () => {
        vi.useFakeTimers()
        try {
            const body = document.createElement('div'); body.dataset.aiResultText = ''; body.textContent = 'A selected result phrase'; document.body.append(body)
            const range = document.createRange(); range.setStart(body.firstChild!, 2); range.setEnd(body.firstChild!, 17)
            document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
            const submit = vi.fn(() => true), capture = vi.fn((text: string) => ({ key: text, current: () => true, submit }))
            const value: ContextualLookupUiContext = { mode: 'result', owner: {}, locale: 'en', current: () => true, canQuery: () => true,
                automatic: { get: () => true }, view: { body, capture, onSelectionStart: vi.fn() } }
            vi.mocked(loadContextualLookupUi).mockRejectedValueOnce(new Error('Unavailable'))
            await harness(value); expect(container.textContent).toBe('Retry')
            vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount: mountContextualLookupUi })
            const focus = document.activeElement
            await act(async () => container.querySelector('button')!.click())
            expect(document.activeElement).toBe(focus); expect(body.textContent).toBe('A selected result phrase')
            vi.advanceTimersByTime(600); expect(submit).not.toHaveBeenCalled()
            slot.querySelector<HTMLButtonElement>('button')!.click(); expect(submit).toHaveBeenCalledOnce()
        } finally { vi.useRealTimers() }
    })
    it('registers Quick suspension before loading and retires its pending display ticket without remount or focus on return', async () => {
        let suspend: (() => void) | undefined, finish!: (api: ContextualLookupUiApi) => void, live = true
        const query = vi.fn()
        const value: ContextualLookupUiContext = { mode: 'quick', owner: {}, locale: 'en', current: () => live, canQuery: () => true, onElements: vi.fn(), onSuspend: callback => { suspend = callback },
            view: { text: 'Original', currentTerm: undefined, blocked: false, canQuery: true, speechAvailable: false, speaking: false,
                normalizeRange: () => undefined, onComposition: vi.fn(), onQuery: query, onListen: vi.fn() } }
        vi.mocked(loadContextualLookupUi).mockImplementationOnce(() => { expect(typeof suspend).toBe('function'); return new Promise(resolve => { finish = resolve }) })
        const render = await harness(value)
        expect(container.querySelector('button')?.dataset.phase).toBe('1')
        live = false; await act(async () => suspend!()); live = true; await render(value)
        expect(container.querySelector('button')?.dataset.phase).toBe('3')
        const stale = vi.fn(() => handle()); field.focus(); await act(async () => finish({ mount: stale }))
        expect(stale).not.toHaveBeenCalled(); expect(loadContextualLookupUi).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(field)
        const current = handle(); vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount: () => current })
        await act(async () => container.querySelector('button')!.click())
        expect(container.querySelector('button')?.dataset.phase).toBe('0')
        live = false; await act(async () => suspend!()); live = true; await render(value)
        expect(current.cancelPending).toHaveBeenCalledOnce(); expect(current.retire).not.toHaveBeenCalled(); expect(loadContextualLookupUi).toHaveBeenCalledTimes(2)
        expect(query).not.toHaveBeenCalled(); expect(document.activeElement).toBe(field)
    })
    it('reports loading only for a retry, never for the first load of an owner', async () => {
        const state = () => { const { phase, retrying } = container.querySelector('button')!.dataset; return [phase, retrying] }
        const loads: { resolve: (api: ContextualLookupUiApi) => void; reject: (reason: Error) => void }[] = []
        vi.mocked(loadContextualLookupUi).mockImplementation(() => new Promise((resolve, reject) => { loads.push({ resolve, reject }) }))
        const render = await harness(options({}))
        expect(state()).toEqual(['1', 'false'])
        await act(async () => loads[0]!.reject(new Error('Unavailable')))
        expect(state()).toEqual(['2', 'false'])
        await act(async () => container.querySelector('button')!.click())
        expect(state()).toEqual(['1', 'true'])
        await act(async () => loads[1]!.resolve({ mount: handle }))
        expect(state()).toEqual(['0', 'false'])
        await render(options({}))
        expect(state()).toEqual(['1', 'false'])
    })
    it('refuses an old deferred API after same text receives a new owner', async () => {
        let finish!: (api: ContextualLookupUiApi) => void
        vi.mocked(loadContextualLookupUi).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
        const current = handle(), mount = vi.fn(() => current)
        vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount })
        const render = await harness(options({})), stale = vi.fn(() => handle())
        await render(options({})); await act(async () => finish({ mount: stale }))
        expect(stale).not.toHaveBeenCalled(); expect(mount).toHaveBeenCalledOnce(); expect(current.retire).not.toHaveBeenCalled()
    })
    it('retains the same owner across locale/candidate updates and retires only its own handle', async () => {
        const current = handle(), mount = vi.fn(() => current), owner = {}
        vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount })
        const render = await harness(options(owner)); await render({ ...options(owner), locale: 'zh-CN' })
        expect(mount).toHaveBeenCalledOnce(); expect(current.update).toHaveBeenCalled(); expect(current.retire).not.toHaveBeenCalled()
        await render(undefined); expect(current.retire).toHaveBeenCalledOnce()
    })
    it('late completion after unmount cannot mount, focus or change a fresh handle', async () => {
        let finish!: (api: ContextualLookupUiApi) => void
        vi.mocked(loadContextualLookupUi).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
        const render = await harness(options({})), mount = vi.fn(() => handle())
        await render(undefined); field.focus(); await act(async () => finish({ mount }))
        expect(mount).not.toHaveBeenCalled(); expect(document.activeElement).toBe(field)
    })
    it('waits for liveness after the first layout commit without starting a request', async () => {
        let live = false
        vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount: mountContextualLookupUi })
        const owner = {}, value = { ...options(owner), current: () => live }, render = await harness(value)
        expect(loadContextualLookupUi).not.toHaveBeenCalled()
        live = true; await render(value)
        expect(loadContextualLookupUi).toHaveBeenCalledOnce(); expect(slot.querySelector('input')).toBeNull()
        expect(value.automatic?.capture).not.toHaveBeenCalled()
    })
    it('shows local failure, rejects an incomplete handle, and retries without focus or capture', async () => {
        const invalidRetire = vi.fn()
        vi.mocked(loadContextualLookupUi).mockResolvedValueOnce({ mount: () => ({ retire: invalidRetire }) as unknown as ContextualLookupUiHandle })
        const value = options({}), render = await harness(value)
        expect(container.textContent).toContain('Retry'); expect(invalidRetire).toHaveBeenCalledOnce()
        vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount: mountContextualLookupUi })
        field.focus(); await act(async () => container.querySelector('button')!.click()); await render(value)
        expect(loadContextualLookupUi).toHaveBeenCalledTimes(2); expect(document.activeElement).toBe(field)
        expect(value.automatic?.capture).not.toHaveBeenCalled()
    })
    it('StrictMode defers attachment and rejects retired mount tickets', async () => {
        const mounts: ContextualLookupUiHandle[] = []
        vi.mocked(loadContextualLookupUi).mockResolvedValue({ mount: value => { const mounted = mountContextualLookupUi(value); mounts.push(mounted); return mounted } })
        const value = options({}); await harness(value, true)
        expect(slot.querySelectorAll('.lookup-automatic')).toHaveLength(1); expect(mounts).toHaveLength(1)
        expect(value.automatic?.capture).not.toHaveBeenCalled()
    })
    it('retires the successful retry handle when the component actually unmounts', async () => {
        const current = handle(), mount = vi.fn(() => current)
        vi.mocked(loadContextualLookupUi).mockRejectedValueOnce(new Error('Missing contextual script')).mockResolvedValue({ mount })
        await harness(options({}))
        expect(container.textContent).toContain('Retry')
        await act(async () => container.querySelector('button')!.click())
        expect(mount).toHaveBeenCalledOnce()
        await act(async () => root.unmount())
        expect(current.retire).toHaveBeenCalledOnce()
        root = createRoot(container)
    })
})
