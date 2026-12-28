import type { TranslationStartMessageV1 } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { copyQuickResult, QUICK_RESULT_LIMIT } from './quick-navigation'
import { createQuickNavigationSession, type QuickTaskBinding } from './quick-navigation-session'

const text = 'A bank beside another bank.'
const first = { start: 2, end: 6 }, second = { start: 22, end: 26 }
const content = { selection: { text, capturedAt: 123, rect: { left: 1, top: 2, right: 3, bottom: 4, width: 2, height: 2 } }, control: true }
const input = (range?: typeof first): TranslationStartMessageV1['payload'] => ({ text, sourceLanguage: 'en', targetLanguage: 'ja', actionId: range ? 'translate' : 'polish', ...(range ? { contextualLookup: range } : {}) })
const binding = (range?: typeof first): QuickTaskBinding => ({ capture: vi.fn(() => ({ result: copyQuickResult({ status: 'completed', text: range ? 'meaning' : 'parent', input: input(range), outputRenderingFormat: 'markdown' }), defaultAction: { id: 'custom', name: 'Parent action' } })), retire: vi.fn(), suspendTransient: () => undefined, canNavigate: () => true })

describe('Quick explicit contextual activation', () => {
    it('captures then retires before publishing exactly one new task on the same source, keeping the card writer', () => {
        const order: string[] = [], revoke = vi.fn(() => order.push('revoke'))
        const session = createQuickNavigationSession({ ...content, writeback: { available: () => true, subscribe: () => () => undefined, replace: vi.fn(), revoke } }, change => order.push(change))
        const parent = session.getActivation(), live = binding()
        const capture = live.capture
        live.capture = () => { order.push('capture'); return capture() }
        live.retire = () => { order.push('retire') }
        parent.register(live)
        const range = { ...first }
        expect(parent.chooseLookup(range)).toBe('opened')
        expect(order.slice(-3)).toEqual(['capture', 'retire', 'lookup'])
        range.start = 3
        const next = session.getActivation()
        expect(next.entry).toMatchObject({ id: 1, sourceId: 0, selection: content.selection, contextualLookup: first, actionChoice: 'translate', result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } })
        expect(parent.chooseLookup(second)).toBe('rejected')
        expect(session.getState().entries[0]).toMatchObject({ result: { text: 'parent', input: input(), outputRenderingFormat: 'markdown' }, defaultAction: { id: 'custom', name: 'Parent action' } })
        expect(next.entry.contextualLookup).not.toBe(range)
        expect(session.getWriteback()).toBeDefined()
        expect(revoke).not.toHaveBeenCalled()
    })

    it('same range retries the current activation without removing forward; a new range removes forward', () => {
        const session = createQuickNavigationSession(content, () => undefined)
        session.getActivation().register(binding())
        session.getActivation().chooseLookup(first)
        session.getActivation().register(binding(first))
        session.getActivation().chooseLookup(second)
        session.getActivation().register(binding(second))
        session.navigate(-1)
        const task = session.getActivation()
        task.register(binding(first))
        expect(task.chooseLookup(first)).toBe('current')
        const attempt = {}
        task.beginAttempt(attempt)
        expect(task.acceptInput(input(first), attempt)).toBe(true)
        expect(session.canNavigate(1)).toBe(true)
        expect(task.chooseLookup({ start: 14, end: 21 })).toBe('opened')
        expect(session.getState().entries.map(entry => entry.id)).toEqual([0, 1, 3])
        expect(session.canNavigate(1)).toBe(false)
    })

    it('a changed actual target branches once while preserving the active range and both prior results', () => {
        const session = createQuickNavigationSession(content, () => undefined)
        session.getActivation().register(binding())
        session.getActivation().chooseLookup(first)
        const task = session.getActivation(), attempt = {}
        task.register(binding(first)); task.beginAttempt(attempt)
        const payload = { ...input(first), targetLanguage: 'de' }
        expect(task.acceptInput(payload, attempt)).toBe(true)
        expect(task.acceptInput(payload, attempt)).toBe(false)
        expect(session.getActivation()).toBe(task)
        expect(session.getState().entries).toHaveLength(3)
        expect(session.getState().entries[2]).toMatchObject({ contextualLookup: first, result: { input: payload } })
        expect(session.getState().entries[1]?.result.text).toBe('meaning')
    })

    it('Full Translate always leaves context even with Translate selected, and Back keeps the card writer', () => {
        const revoke = vi.fn(), session = createQuickNavigationSession({ ...content, writeback: { available: () => true, subscribe: () => () => undefined, replace: vi.fn(), revoke } }, () => undefined)
        session.getActivation().register(binding()); session.getActivation().chooseLookup(first)
        session.getActivation().register(binding(first))
        expect(session.getActivation().chooseAction('translate')).toBe(true)
        expect(session.getActivation().entry.contextualLookup).toBeUndefined()
        expect(session.getActivation().entry.actionChoice).toBe('translate')
        expect(session.getActivation().entry.result.text).toBe('')
        session.getActivation().register(binding())
        session.navigate(-1)
        expect(session.getActivation().entry.contextualLookup).toEqual(first)
        session.getActivation().register(binding(first)); session.navigate(-1)
        expect(session.getActivation().entry.result.text).toBe('parent')
        expect(session.getWriteback()).toBeDefined()
        expect(revoke).not.toHaveBeenCalled()
    })

    it('rejects noncanonical, old, busy and mismatched context input before it can create an entry', () => {
        const session = createQuickNavigationSession(content, () => undefined), task = session.getActivation()
        const live = binding()
        task.register(live)
        for (const range of [{ start: 1, end: 6 }, { start: 0, end: text.length }, { start: 2, end: 99 }, { start: 2.5, end: 6 }]) expect(task.chooseLookup(range)).toBe('rejected')
        live.canLookup = () => false
        expect(task.chooseLookup(first)).toBe('rejected')
        live.canLookup = () => true
        task.chooseLookup(first)
        const context = session.getActivation(), attempt = {}
        context.beginAttempt(attempt)
        expect(context.acceptInput(input(second), attempt)).toBe(false)
        expect(context.acceptInput({ ...input(first), actionId: 'polish' }, attempt)).toBe(false)
        expect(context.acceptInput(input(first), attempt)).toBe(true)
        expect(task.chooseLookup(second)).toBe('rejected')
        expect(session.getState().entries).toHaveLength(2)
    })

    it('keeps the existing 50-entry and old-text caps across repeated contextual ranges', () => {
        const selection = { ...content.selection, text: 'a '.repeat(100) }
        const session = createQuickNavigationSession({ selection }, () => undefined)
        for (let index = 0; index < 60; index++) {
            session.getActivation().register({ ...binding(), capture: () => ({ result: { status: 'completed', text: 'x'.repeat(QUICK_RESULT_LIMIT), outputRenderingFormat: 'text' } }) })
            expect(session.getActivation().chooseLookup({ start: index * 2, end: index * 2 + 1 })).toBe('opened')
        }
        const state = session.getState()
        expect(state.entries.length).toBeLessThanOrEqual(50)
        expect(state.entries.filter((_entry, index) => index !== state.cursor).reduce((sum, entry) => sum + entry.selection.text.length + entry.result.text.length, 0)).toBeLessThanOrEqual(2_000_000)
        expect(state.entries[state.cursor]?.contextualLookup).toEqual({ start: 118, end: 119 })
    })
})
