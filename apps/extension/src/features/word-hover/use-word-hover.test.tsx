import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechOperation } from '../speech/use-speech'
import type { WordHoverApi, WordHoverHandle, WordHoverOptions } from './word-hover-api'
import { loadWordHover } from './load-word-hover'
import { useWordHover } from './use-word-hover'

vi.mock('./load-word-hover', () => ({ loadWordHover: vi.fn() }))
let root: Root | undefined, container: HTMLDivElement
const input = document.createElement('div')
const options = (owner: object, locale: 'en' | 'zh-CN' = 'en'): Omit<WordHoverOptions, 'root'> => ({ owner, current: () => true, revision: 0, providerId: 'p', modelId: 'm', targetLanguage: 'en', locale, presentation: 'text', lookupId: async () => undefined, collect: async () => 'id', forget: async () => undefined, reader: { available: false, getState: () => ({ status: 'idle' }), speak: () => ({} as SpeechOperation), stop: vi.fn() }, openDetails: () => false })
const handle = () => ({ update: vi.fn(), retire: vi.fn(), dismiss: vi.fn() } satisfies WordHoverHandle)
async function mount(value: Omit<WordHoverOptions, 'root'>) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement('div'); document.body.append(container, input); root = createRoot(container)
    const ref = { current: input }
    function Harness({ value }: { value: Omit<WordHoverOptions, 'root'> }) { useWordHover(value, ref); return null }
    const render = async (next: Omit<WordHoverOptions, 'root'>) => { await act(async () => root!.render(<Harness value={next} />)) }
    await render(value)
    return render
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.replaceChildren(); vi.clearAllMocks() })
describe('lazy word bridge identity', () => {
    it('a late old loader does not mount or focus the new owner', async () => {
        let resolve!: (api: WordHoverApi) => void
        vi.mocked(loadWordHover).mockReturnValueOnce(new Promise(accept => { resolve = accept }))
        const next = handle(), nextMount = vi.fn(() => next)
        vi.mocked(loadWordHover).mockResolvedValue({ mount: nextMount })
        const render = await mount(options({})), oldMount = vi.fn(() => handle())
        await render(options({}))
        await act(async () => resolve({ mount: oldMount }))
        expect(oldMount).not.toHaveBeenCalled(); expect(nextMount).toHaveBeenCalledOnce()
    })
    it('locale/reader updates retain a current attachment', async () => {
        const current = handle(), load = vi.fn(() => current)
        vi.mocked(loadWordHover).mockResolvedValue({ mount: load })
        const owner = {}, render = await mount(options(owner))
        await render(options(owner, 'zh-CN'))
        expect(load).toHaveBeenCalledOnce(); expect(current.retire).not.toHaveBeenCalled()
        expect(current.update).toHaveBeenCalledWith(expect.objectContaining({ locale: 'zh-CN' }))
    })
    it('loader failure waits for fresh entry and ignores retired retry callbacks', async () => {
        vi.mocked(loadWordHover).mockRejectedValueOnce(new Error('private loader error'))
        const owner = {}, render = await mount(options(owner))
        await render(options(owner, 'zh-CN'))
        expect(container.childElementCount).toBe(0)
        expect(loadWordHover).toHaveBeenCalledOnce()
        const current = handle()
        vi.mocked(loadWordHover).mockResolvedValue({ mount: () => current })
        await act(async () => input.dispatchEvent(new Event('pointerenter')))
        input.dispatchEvent(new Event('pointerenter'))
        expect(loadWordHover).toHaveBeenCalledTimes(2)
        await render(options({}))
        expect(current.retire).toHaveBeenCalledOnce()
    })
})
