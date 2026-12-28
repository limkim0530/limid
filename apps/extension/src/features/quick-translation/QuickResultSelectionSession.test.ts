import { describe, expect, it, vi } from 'vitest'
import type { TranslationStartMessageV1 } from '@limid/contracts'
import { resultSelectionInput } from '../translation/result-selection-input'
import { copyQuickResult } from './quick-navigation'
import { createQuickNavigationSession, type QuickTaskBinding } from './quick-navigation-session'

const selection = { text: 'Original parent passage', capturedAt: 10, rect: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 } }
const input = { text: selection.text, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', providerId: 'old', modelId: 'old-model' }
function setup() {
    const order: string[] = [], revoke = vi.fn(() => order.push('revoke'))
    const session = createQuickNavigationSession({ selection, control: true, writeback: { available: () => true, subscribe: () => () => undefined, revoke, replace: vi.fn() } }, change => order.push(change))
    let result = copyQuickResult({ status: 'completed', text: 'A selected English phrase.', outputRenderingFormat: 'markdown', input })
    const parent = session.getActivation()
    const binding: QuickTaskBinding = { capture: () => { order.push('capture'); return { result } }, retire: () => order.push('retire'), suspendTransient: () => undefined, canNavigate: () => true, canLookup: () => true }
    parent.register(binding); order.length = 0
    return { session, parent, order, revoke, proof: () => result, change: (next: typeof result) => { result = next } }
}
describe('ordinary Quick result branch', () => {
    it('captures the parent, revokes page capabilities but keeps the card writer, accepts the current language pair once and restores both results', () => {
        const s = setup(), original = s.proof()
        const candidate = resultSelectionInput('English phrase', original, {})
        expect(s.parent.chooseResultSelection(candidate, original)).toBe(true)
        expect(s.order).toEqual(['capture', 'retire', 'word'])
        expect(s.parent.chooseResultSelection(candidate, original)).toBe(false)
        const child = s.session.getActivation(), attempt = {}
        expect(child.entry).toMatchObject({ selection: { text: 'English phrase' }, control: false, selectionTruncated: false, derivedInput: {
            sourceLanguage: 'auto', targetLanguage: 'auto', actionId: 'translate', providerId: 'old', modelId: 'old-model',
        } })
        expect(child.entry).not.toHaveProperty('contextualLookup'); expect(child.entry.derivedInput).not.toHaveProperty('wordLookup')
        child.beginAttempt(attempt)
        const prepared = { ...candidate, autoTargets: { first: 'zh-Hans', second: 'en' } }
        expect(child.acceptInput({ ...prepared, actionId: 'summarize' }, attempt)).toBe(false)
        expect(child.acceptInput({ ...prepared, sourceLanguage: 'en' }, attempt)).toBe(false)
        expect(child.acceptInput(prepared, attempt)).toBe(true); expect(child.acceptInput(prepared, attempt)).toBe(false)
        child.register({ capture: () => ({ result: copyQuickResult({ status: 'completed', text: '中文词组', outputRenderingFormat: 'text', input: prepared }) }), retire: vi.fn(), suspendTransient: vi.fn(), canNavigate: () => true })
        expect(s.session.navigate(-1)).toBe(true); expect(s.session.getActivation().mode).toBe('restore')
        expect(s.session.getActivation().entry.result).toEqual(original); expect(s.session.getWriteback()).toBeDefined(); expect(s.revoke).not.toHaveBeenCalled()
        expect(s.session.navigate(1)).toBe(true); expect(s.session.getActivation().entry.result).toMatchObject({ text: '中文词组', input: prepared })
    })
    it.each(['input', 'text', 'status'] as const)('rejects stale %s proof before retire or capability revocation', kind => {
        const s = setup(), proof = s.proof(), candidate = resultSelectionInput('phrase', proof, {})
        s.change({ ...proof, ...(kind === 'input' ? { input: { ...input, text: 'different' } } : kind === 'text' ? { text: 'Changed result' } : { status: 'cancelled' }) })
        expect(s.parent.chooseResultSelection(candidate, proof)).toBe(false)
        expect(s.order).toEqual(['capture']); expect(s.revoke).not.toHaveBeenCalled(); expect(s.session.canNavigate(-1)).toBe(false)
    })
    it.each([{ contextualLookup: { start: 0, end: 4 } }, { wordLookup: 'details' }, { settingsRevision: 2 }, { lookupSourceLanguage: 'ja' },
        { forceRefresh: true }, { text: 'a'.repeat(20_001) }, { text: '\ud800' }, { targetLanguage: 'ja' }, { actionId: 'polish' }])('rejects malformed ordinary payload %j without branching', patch => {
        const s = setup(), proof = s.proof()
        expect(s.parent.chooseResultSelection({ ...resultSelectionInput('phrase', proof, {}), ...patch } as TranslationStartMessageV1['payload'], proof)).toBe(false)
        expect(s.revoke).not.toHaveBeenCalled(); expect(s.session.canNavigate(-1)).toBe(false)
    })
})
