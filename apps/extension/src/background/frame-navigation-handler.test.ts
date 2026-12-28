import { describe, expect, it, vi } from 'vitest'
import { fakeFrameContext } from '../test-utils/frames'
import { createFrameNavigationHandler } from './frame-navigation-handler'
import type { FrameTarget } from '../platform/chrome/frames/chrome-frame-context'

describe('Chrome ancestor navigation delivery', () => {
    it('sends only exact browser-proved descendant documents and tolerates an independently detached child', async () => {
        const frames = fakeFrameContext()
        const descendants = vi.fn(async () => [{ tabId: 1, frameId: 3, documentId: 'child' }, { tabId: 1, frameId: 5, documentId: 'nested' }])
        frames.descendants = descendants
        const refreshSiteContext = vi.fn(async (target: FrameTarget) => { if (target.frameId === 3) throw new Error('detached') })
        const handle = createFrameNavigationHandler(frames, { refreshSiteContext })
        await handle({ tabId: 1, frameId: 2, documentId: 'parent' })
        expect(descendants).toHaveBeenCalledWith({ tabId: 1, frameId: 2, documentId: 'parent' })
        expect(refreshSiteContext.mock.calls).toEqual([[{ tabId: 1, frameId: 3, documentId: 'child' }], [{ tabId: 1, frameId: 5, documentId: 'nested' }]])
    })
    it('does not read metadata for invalid browser targets', async () => {
        const frames = fakeFrameContext(), descendants = vi.fn()
        frames.descendants = descendants
        const handle = createFrameNavigationHandler(frames, { refreshSiteContext: vi.fn() })
        await handle({ tabId: -1, frameId: 0, documentId: 'root' })
        await handle({ tabId: 1, frameId: 0, documentId: '' })
        expect(descendants).not.toHaveBeenCalled()
    })
})
