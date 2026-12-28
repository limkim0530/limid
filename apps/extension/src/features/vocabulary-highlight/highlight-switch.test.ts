import { describe, expect, it, vi } from 'vitest'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import { createHighlightSwitch } from './highlight-switch'
import type { VocabularyHighlightApi } from './vocabulary-highlight-api'

const policy = (change: { enabled?: boolean; highlight?: boolean; accentColor?: string } = {}) => {
    const base = failOpenSitePolicy()
    return { ...base, enabled: change.enabled ?? true, highlight: change.highlight ?? true, appearance: { ...base.appearance, accentColor: change.accentColor ?? null } }
}

function setup() {
    const handle = { refresh: vi.fn(), stop: vi.fn() }
    const api = { mount: vi.fn(() => handle) }
    const finish: ((result: VocabularyHighlightApi | Error) => void)[] = []
    const load = vi.fn(() => new Promise<VocabularyHighlightApi>((resolve, reject) => {
        finish.push((result) => { if (result instanceof Error) reject(result); else resolve(result) })
    }))
    /** Resolves after every callback of the finished load has run. */
    const settle = async (index: number, result: VocabularyHighlightApi | Error): Promise<void> => {
        finish[index]!(result)
        for (let step = 0; step < 10; step += 1) await Promise.resolve()
    }
    return { handle, api, load, settle, control: createHighlightSwitch(load) }
}

describe('createHighlightSwitch', () => {
    it('loads nothing by default or on a page that is turned off', () => {
        const { control, load } = setup()
        control.apply(failOpenSitePolicy())
        control.apply(policy({ highlight: false }))
        control.apply(policy({ enabled: false }))
        control.stop()
        expect(load).not.toHaveBeenCalled()
    })
    it('starts once, looks again on every later policy and stops with the page or the setting', async () => {
        const { control, load, api, handle, settle } = setup()
        control.apply(policy())
        control.apply(policy({ accentColor: '#aa00ff' }))
        await settle(0, api)
        expect(load).toHaveBeenCalledTimes(1)
        expect(api.mount).toHaveBeenCalledExactlyOnceWith({ accentColor: '#aa00ff' })
        control.apply(policy())
        expect(handle.refresh).toHaveBeenCalledExactlyOnceWith({ accentColor: null })
        control.apply(policy({ enabled: false }))
        expect(handle.stop).toHaveBeenCalledTimes(1)
        control.stop()
        expect(handle.stop).toHaveBeenCalledTimes(1)
    })
    it('does not start when it was turned off while the script was loading', async () => {
        const { control, api, settle } = setup()
        control.apply(policy())
        control.apply(policy({ highlight: false }))
        await settle(0, api)
        expect(api.mount).not.toHaveBeenCalled()
    })
    it('tries to load again with the next policy after a failure', async () => {
        const { control, load, api, settle } = setup()
        control.apply(policy())
        await settle(0, new Error('blocked'))
        control.apply(policy())
        expect(load).toHaveBeenCalledTimes(2)
        await settle(1, api)
        expect(api.mount).toHaveBeenCalledTimes(1)
    })
})
