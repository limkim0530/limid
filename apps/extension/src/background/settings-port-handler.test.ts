import { describe, expect, it, vi } from 'vitest'
import { setImmediate as nextTask } from 'node:timers/promises'
import type { SettingsPortMessageV1 } from '@limid/contracts'
import { contentSender, fakeFrameContext, frameContext } from '../test-utils/frames'
import { memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { createSettingsPortHandler, type SettingsPortLike } from './settings-port-handler'

function port(sender: SettingsPortLike['sender']) {
    const posted: SettingsPortMessageV1[] = []
    let close: () => void = () => undefined
    return { posted, sender, disconnect: vi.fn(), postMessage: (message: SettingsPortMessageV1) => { posted.push(message) },
        onDisconnect: { addListener(listener: () => void) { close = listener } }, close: () => close() }
}

describe('current frame Settings notifications', () => {
    it('rejects opaque, other-extension and unidentified ports synchronously', () => {
        const handler = createSettingsPortHandler({ extensionId: 'ext', frames: fakeFrameContext(), settings: memorySettings(TEST_SETTINGS) })
        for (const sender of [undefined, contentSender('https://example.com', { origin: 'null' }), contentSender('https://example.com', { id: 'other' }), { id: 'ext', url: 'https://example.com' }]) {
            const p = port(sender); handler.connect(p); expect(p.disconnect).toHaveBeenCalledOnce(); expect(p.posted).toEqual([])
        }
    })
    it('does not turn an unavailable content context into a global projection', async () => {
        const frames = fakeFrameContext(); frames.resolveSender = async () => undefined
        const handler = createSettingsPortHandler({ extensionId: 'ext', frames, settings: memorySettings(TEST_SETTINGS) })
        const p = port(contentSender('https://example.com')); handler.connect(p)
        await nextTask()
        expect(p.posted).toEqual([])
    })
    it('drops late initial/current metadata after a newer broadcast or disconnect while keeping the effective page defaults', async () => {
        const frames = fakeFrameContext()
        const releases: (() => void)[] = []
        frames.resolveSender = () => new Promise(resolve => releases.push(() => resolve(frameContext({ tabId: 1, frameId: 0, documentId: 'd0' }, ['https://example.com/']))))
        const handler = createSettingsPortHandler({ extensionId: 'ext', frames, settings: memorySettings(TEST_SETTINGS) })
        const p = port(contentSender('https://example.com'))
        handler.connect(p)
        await vi.waitFor(() => expect(releases).toHaveLength(1))
        const latest = { ...TEST_SETTINGS, speech: { ...TEST_SETTINGS.speech, rate: 1.5 }, sites: { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', targetLanguage: 'ja' }] } }
        handler.settingsChanged(latest)
        releases[1]!()
        await vi.waitFor(() => expect(p.posted).toHaveLength(1))
        releases[0]!()
        await nextTask()
        expect(p.posted).toHaveLength(1)
        expect(p.posted[0]).toMatchObject({ payload: { speech: { rate: 1.5 }, translation: { targetLanguage: 'ja' } } })
        handler.settingsChanged(TEST_SETTINGS)
        p.close()
        releases[2]!()
        await nextTask()
        expect(p.posted).toHaveLength(1)
    })
})
