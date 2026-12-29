import { describe, expect, it, vi } from 'vitest'
import type { TranslationStartMessageV1 } from '@limid/contracts'
import { copyQuickInput, copyQuickResult } from './quick-navigation'
import { createQuickNavigationSession, type QuickTaskBinding } from './quick-navigation-session'

const selection = { text: 'Original parent passage', capturedAt: 10, rect: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 } }
const input: TranslationStartMessageV1['payload'] = { text: 'careful', sourceLanguage: 'auto', targetLanguage: 'fr', providerId: 'p', modelId: 'm', actionId: 'translate', wordLookup: 'details' }
describe('Quick details data branch', () => {
    it('captures before retire, keeps source identity and the card writer, and accepts only exact details defaults once', () => {
        const order: string[] = [], revoke = vi.fn(() => order.push('revoke'))
        const session = createQuickNavigationSession({ selection, control: true, writeback: { available: () => true, subscribe: () => () => undefined, revoke, replace: vi.fn() } }, change => order.push(change))
        const parent = session.getActivation()
        const original = { text: selection.text, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', providerId: 'old', modelId: 'old-model' }
        const binding: QuickTaskBinding = { capture: () => { order.push('capture'); return { result: { status: 'completed', text: 'latest parent raw', outputRenderingFormat: 'markdown', input: original } } }, retire: () => order.push('retire'), suspendTransient: () => undefined, canNavigate: () => true, canLookup: () => true }
        parent.register(binding); order.length = 0
        expect(parent.chooseWordDetails(input)).toBe(true)
        expect(order).toEqual(['capture', 'retire', 'word'])
        const details = session.getActivation()
        expect(details.entry).toMatchObject({ sourceId: parent.entry.sourceId, selection: { text: 'careful' }, control: false, selectionTruncated: false, derivedInput: input })
        expect(details.entry.id).not.toBe(parent.entry.id); expect(session.getWriteback()).toBeDefined(); expect(parent.current()).toBe(false)
        const attempt = {}; details.beginAttempt(attempt)
        expect(details.acceptInput({ ...input, targetLanguage: 'ja' }, attempt)).toBe(false)
        expect(details.acceptInput(input, attempt)).toBe(true); expect(details.acceptInput(input, attempt)).toBe(false)
        expect(session.navigate(-1)).toBe(true); expect(session.getActivation().entry.result).toMatchObject({ text: 'latest parent raw', input: original })
        expect(session.getWriteback()).toBeDefined(); expect(revoke).not.toHaveBeenCalled()
        expect(session.navigate(1)).toBe(true); expect(session.getActivation().entry.derivedInput).toEqual(input)
    })
    it('clears mode for another Action and never persists preview/revision into copied input', () => {
        const session = createQuickNavigationSession({ selection }, () => undefined)
        session.getActivation().chooseWordDetails(input)
        expect(session.getActivation().chooseAction('polish')).toBe(true)
        expect(session.getActivation().entry.derivedInput).toBeUndefined()
        expect(copyQuickInput({ ...input, settingsRevision: 99 })).not.toHaveProperty('settingsRevision')
        expect(copyQuickInput({ ...input, wordLookup: 'preview', settingsRevision: 99 })).not.toHaveProperty('wordLookup')
        expect(copyQuickResult({ status: 'completed', text: 'stored', outputRenderingFormat: 'text', input }).input).toEqual(input)
    })
    it('opens a part of the text as ordinary text on the same source, and nothing for a range it does not have', () => {
        const revoke = vi.fn(), session = createQuickNavigationSession({ selection, control: true, writeback: { available: () => true, subscribe: () => () => undefined, revoke, replace: vi.fn() } }, () => undefined), parent = session.getActivation()
        for (const range of [{ start: 0, end: selection.text.length }, { start: 8, end: 16 }, { start: 3, end: 99 }]) expect(parent.choosePart(range)).toBe(false)
        parent.register({ capture: () => ({ result: { status: 'idle', text: '', outputRenderingFormat: 'text' } }), retire: vi.fn(), suspendTransient: () => undefined, canNavigate: () => true, canLookup: () => false })
        expect(parent.choosePart({ start: 0, end: 15 })).toBe(false); expect(session.canNavigate(-1)).toBe(false)
        parent.register({ capture: () => ({ result: { status: 'completed', text: 'parent', outputRenderingFormat: 'text' } }), retire: vi.fn(), suspendTransient: () => undefined, canNavigate: () => true })
        expect(parent.choosePart({ start: 0, end: 15 })).toBe(true); expect(parent.current()).toBe(false)
        const { entry } = session.getActivation()
        expect(entry).toMatchObject({ sourceId: parent.entry.sourceId, selection: { text: 'Original parent' }, control: false, actionChoice: 'translate', result: { status: 'idle' } })
        expect(entry).not.toHaveProperty('derivedInput'); expect(entry).not.toHaveProperty('contextualLookup'); expect(revoke).not.toHaveBeenCalled()
    })
    it.each([{ text: 'one-two' }, { wordLookup: undefined }, { actionId: 'polish' }, { providerId: undefined }, { settingsRevision: 0 }, { contextualLookup: { start: 0, end: 3 } }])('rejects malformed details without capturing or revoking: %j', patch => {
        const session = createQuickNavigationSession({ selection }, () => undefined), capture = vi.fn(), retire = vi.fn()
        session.getActivation().register({ capture, retire, suspendTransient: () => undefined, canNavigate: () => true })
        expect(session.getActivation().chooseWordDetails({ ...input, ...patch })).toBe(false); expect(capture).not.toHaveBeenCalled(); expect(retire).not.toHaveBeenCalled(); expect(session.canNavigate(-1)).toBe(false)
    })
})
