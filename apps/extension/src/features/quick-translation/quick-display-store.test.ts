import type { SettingsProjectionV1 } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createQuickDisplayStore } from './quick-display-store'

const projection: SettingsProjectionV1 = { version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }], hasDefaultProvider: true, defaultProviderId: 'p', defaultModelId: 'm', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }, speech: { rate: 2, voices: [{ language: 'en', voiceURI: 'voice' }] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }

describe('card-owned narrow display', () => {
    it('has safe defaults and retains the language pair but no other request defaults', () => {
        const store = createQuickDisplayStore()
        expect(store.getSnapshot()).toEqual({ actions: [], speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, settingsChanged: false })
        store.receive(projection)
        expect(Object.keys(store.getSnapshot()).sort()).toEqual(['actions', 'autoTargets', 'rendering', 'revision', 'settingsChanged', 'speech'])
    })
    it('lets a legal Port supersede an earlier get, including an identical repeated Port', () => {
        const store = createQuickDisplayStore()
        const attempt = store.begin()
        store.receive(projection)
        store.adoptGet(attempt, { ...projection, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } })
        expect(store.getSnapshot().rendering.markdown).toBe(false)
        expect(store.getSnapshot().settingsChanged).toBe(false)
        const nextAttempt = store.begin()
        store.receive(projection)
        store.adoptGet(nextAttempt, { ...projection, speech: { rate: 1, voices: [] } })
        expect(store.getSnapshot().speech.rate).toBe(2)
        expect(store.getSnapshot().settingsChanged).toBe(false)
    })
    it('keeps identical connection snapshots quiet and preserves a real change until an explicit request', () => {
        const store = createQuickDisplayStore(), notify = vi.fn()
        const detach = store.subscribe(notify)
        store.receive(projection)
        expect(store.getSnapshot().settingsChanged).toBe(false)
        store.receive(structuredClone(projection))
        expect(store.getSnapshot().settingsChanged).toBe(false)
        const changed = { ...projection, revision: 1 }
        store.receive(changed)
        expect(store.getSnapshot().settingsChanged).toBe(true)
        store.receive(structuredClone(changed))
        expect(store.getSnapshot().settingsChanged).toBe(true)
        const marker = store.begin()
        expect(store.getSnapshot().settingsChanged).toBe(false)
        store.adoptGet(marker, changed)
        store.receive(structuredClone(changed))
        expect(store.getSnapshot().settingsChanged).toBe(false)
        detach(); const before = notify.mock.calls.length
        store.receive(projection)
        expect(notify).toHaveBeenCalledTimes(before)
    })
    it('treats Reset to revision zero as a change without ordering messages by version', () => {
        const store = createQuickDisplayStore()
        store.receive({ ...projection, revision: 7 })
        store.receive(projection)
        expect(store.getSnapshot().revision).toBe(0)
        expect(store.getSnapshot().settingsChanged).toBe(true)
    })
    it('copies the exact speech projection so no voice or rendering object is shared', () => {
        const store = createQuickDisplayStore()
        const next = structuredClone(projection)
        store.receive(next)
        next.speech.voices[0]!.voiceURI = 'changed'
        next.rendering.markdown = true
        expect(store.getSnapshot().speech.voices[0]!.voiceURI).toBe('voice')
        expect(store.getSnapshot().rendering.markdown).toBe(false)
    })
})
