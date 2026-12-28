import { describe, expect, it, vi } from 'vitest'
import type { PageContextData, PageContextSource } from '../selection/page-context-api'
import { branchQuickPageContext, captureQuickEntry, copyQuickEntry, createQuickNavigation } from './quick-navigation'
import { createQuickNavigationSession, type QuickTaskBinding } from './quick-navigation-session'

const content = (text = 'bank', source?: PageContextSource) => ({ selection: { text, capturedAt: 1,
    rect: { left: 1, right: 2, top: 1, bottom: 2, width: 1, height: 1 } }, ...(source ? { pageContext: source } : {}) })
const data: PageContextData = { text: 'The bank and bank.', contextualLookup: { start: 13, end: 17 } }
const capability = () => ({ prepare: vi.fn(() => 'unavailable' as const), revoke: vi.fn() })
const snapshot = { result: { status: 'completed' as const, text: 'Latest unrendered **parent**.', outputRenderingFormat: 'text' as const,
    input: { text: 'bank', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', providerId: 'p', modelId: 'm' } },
    defaultAction: { id: 'polish', name: 'Polish' } }

describe('approved page context is a plain data branch with the exact original short term', () => {
    it('preserves the latest parent input, result and Action while stripping proof, writeback, control and extra fields', () => {
        const source = capability(), state = createQuickNavigation({ ...content('bank', source), control: true })
        const current = captureQuickEntry(state.entries[0]!, snapshot)
        const result = branchQuickPageContext(state, current, { ...data, kind: 'page', confirm: vi.fn() } as PageContextData)
        expect(result.entries[0]?.result).toEqual(snapshot.result); expect(result.entries[0]?.defaultAction).toEqual(snapshot.defaultAction)
        const entry = result.entries[1]!
        expect(entry.selection.text).toBe(data.text); expect(entry.contextualLookup).toEqual(data.contextualLookup)
        expect(entry.sourceId).toBe(current.sourceId); expect(entry.id).not.toBe(current.id)
        expect(entry.control).toBe(false); expect(entry.selectionTruncated).toBe(false); expect(entry.actionChoice).toBe('translate')
        expect(entry.derivedInput).toBeUndefined(); expect(entry.result.input).toBeUndefined()
        expect(Object.keys(entry)).not.toContain('pageContext'); expect(Object.keys(copyQuickEntry(entry))).not.toContain('kind')
    })
    it('rejects a wrong selected term, an invalid UTF-16 boundary, a whole word, and an oversized complete context without changing the stack', () => {
        const state = createQuickNavigation(content()), current = state.entries[0]!
        for (const candidate of [
            { text: 'The fund and fund.', contextualLookup: data.contextualLookup },
            { text: '😀bank z', contextualLookup: { start: 1, end: 6 } },
            { text: ' bank ', contextualLookup: { start: 1, end: 5 } },
            { text: 'bank ' + 'x'.repeat(1996), contextualLookup: { start: 0, end: 4 } },
            { text: data.text, contextualLookup: { start: 13.5, end: 17 } },
        ]) expect(branchQuickPageContext(state, current, candidate)).toBe(state)
    })
    it.each(['context', 'details', 'selection-truncated', 'result-truncated', 'long-term'] as const)('rejects %s parents', kind => {
        const state = createQuickNavigation(content()), current = { ...state.entries[0]! }
        if (kind === 'context') current.contextualLookup = { start: 0, end: 4 }
        if (kind === 'details') current.derivedInput = { ...snapshot.result.input, wordLookup: 'details' }
        if (kind === 'selection-truncated') current.selectionTruncated = true
        if (kind === 'result-truncated') current.result = { ...current.result, truncated: true }
        if (kind === 'long-term') current.selection = { ...current.selection, text: 'a'.repeat(101) }
        expect(branchQuickPageContext(state, current, data)).toBe(state)
    })
})

describe('the current Quick session owns page capability independently of entries', () => {
    function session() {
        const source = capability(), writeback = { available: () => true, subscribe: () => () => undefined, revoke: vi.fn(), replace: vi.fn(async () => ({ ok: true as const })) }, order: string[] = []
        const result = createQuickNavigationSession({ ...content('bank', source), control: true, writeback }, change => order.push(change))
        let busy = false
        const binding: QuickTaskBinding = { capture: () => snapshot, retire: () => order.push('retire'), suspendTransient: () => undefined, canNavigate: () => true, canLookup: () => !busy }
        result.getActivation().register(binding)
        return { result, source, writeback, order, busy: (value: boolean) => { busy = value } }
    }
    it('captures and retires before activating exactly once; Back and Forward never recover the page capability', () => {
        const s = session(), task = s.result.getActivation()
        expect(task.pageContext()).toBe(s.source); expect(task.choosePageContext(data)).toBe(true)
        expect(s.order.slice(-2)).toEqual(['retire', 'lookup']); expect(task.current()).toBe(false)
        expect(task.choosePageContext(data)).toBe(false); expect(s.source.revoke).toHaveBeenCalledOnce(); expect(s.writeback.revoke).not.toHaveBeenCalled()
        expect(s.result.getWriteback()).toBe(s.writeback); expect(s.result.getActivation().pageContext()).toBeUndefined()
        expect(s.result.navigate(-1)).toBe(true); expect(s.result.getActivation().pageContext()).toBeNull()
        expect(s.result.getActivation().entry.result).toEqual(snapshot.result)
        expect(s.result.navigate(1)).toBe(true); expect(s.source.prepare).not.toHaveBeenCalled()
        s.result.close(); expect(task.pageContext()).toBeUndefined()
    })
    it('rejects a busy or wrong-source submission with no branch or retirement, while ordinary Retry preserves the actual source slot', () => {
        const s = session(), task = s.result.getActivation(), before = s.result.getState()
        s.busy(true); expect(task.choosePageContext(data)).toBe(false); expect(s.result.getState()).toBe(before)
        s.busy(false); expect(task.choosePageContext({ ...data, text: data.text.replaceAll('bank', 'fund') })).toBe(false)
        const attempt = {}; expect(task.beginAttempt(attempt)).toBe(true); expect(task.acceptInput(snapshot.result.input, attempt)).toBe(true)
        expect(task.pageContext()).toBe(s.source); expect(s.source.revoke).not.toHaveBeenCalled()
        s.result.openSource(content('bank'))
        expect(s.result.getActivation().pageContext()).toBeNull(); expect(s.result.getActivation().choosePageContext(data)).toBe(false)
        expect(s.source.revoke).toHaveBeenCalledOnce()
    })
    it('an ordinary Action retires page proof while preserving the original writeback contract; a new actual source has its own slot', () => {
        const s = session(); expect(s.result.getActivation().chooseAction('translate')).toBe(true)
        expect(s.source.revoke).toHaveBeenCalledOnce(); expect(s.result.getWriteback()).toBe(s.writeback)
        const fresh = capability(); s.result.openSource(content('bank', fresh))
        expect(s.result.getActivation().pageContext()).toBe(fresh)
        s.result.setContextEnabled(false); expect(fresh.revoke).toHaveBeenCalledOnce()
        s.result.setContextEnabled(true); expect(s.result.getActivation().pageContext()).toBeNull()
    })
})
