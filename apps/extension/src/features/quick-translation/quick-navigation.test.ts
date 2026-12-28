import { MAX_HISTORY_RESULT_LENGTH } from '@limid/contracts'
import type { TranslationStartMessageV1 } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import type { RestorableTranslationState } from '../translation/use-translation'
import { acceptQuickInput, branchQuickAction, branchQuickLookup, branchQuickTarget, captureQuickEntry, copyQuickEntry, copyQuickResult, createQuickNavigation, limitQuickNavigation, moveQuickNavigation, openQuickSource, QUICK_NAVIGATION_BUDGET, QUICK_RESULT_LIMIT, sameQuickInput, type QuickNavigationState } from './quick-navigation'
import type { QuickUiContent } from './quick-ui-api'

const content = (text: string): QuickUiContent => ({ selection: { text, capturedAt: 1, rect: { left: 0, top: 1, right: 10, bottom: 11, width: 10, height: 10 } } })
const input = (text: string): TranslationStartMessageV1['payload'] => ({ text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'm1', actionId: 'translate' })
const current = (state: QuickNavigationState) => state.entries[state.cursor]!
function twoTasks(): QuickNavigationState {
    const first = createQuickNavigation(content('A'))
    const a = { ...current(first), result: { status: 'completed' as const, text: 'result A', outputRenderingFormat: 'text' as const, input: input('A') } }
    const state = openQuickSource(first, a, content('B'))
    return moveQuickNavigation(state, { ...current(state), result: { status: 'failed', text: 'partial B', outputRenderingFormat: 'inherit', input: input('B') } }, -1)
}

describe('Quick navigation data contract', () => {
    it('uses the contracts result cap and the same user-facing session capacity as Panel', () => {
        expect(QUICK_RESULT_LIMIT).toBe(MAX_HISTORY_RESULT_LENGTH)
        expect(QUICK_NAVIGATION_BUDGET).toEqual({ maxEntries: 50, maxCachedText: 2_000_000 })
    })

    it('starts with one task and treats identical text/time and different controls as new sources', () => {
        const first = content('same')
        first.control = true
        first.writeback = { available: () => true, subscribe: () => () => undefined, replace: async () => ({ ok: true }), revoke: () => undefined }
        const state = createQuickNavigation(first)
        const next = openQuickSource(state, current(state), first)
        expect(next.entries.map(entry => [entry.id, entry.sourceId])).toEqual([[0, 0], [1, 1]])
        expect(next.cursor).toBe(1)
        expect(next.entries.every(entry => !('writeback' in entry) && !('replaceSelection' in entry))).toBe(true)
        expect(next.entries[0]!.selection).not.toBe(first.selection)
        expect(next.entries[0]!.selection.rect).not.toBe(first.selection.rect)
    })

    it('copies all safe nested result fields and strips capabilities and extra fields at every level', () => {
        const source = content('context')
        const state: RestorableTranslationState = { status: 'failed', text: 'safe partial', outputRenderingFormat: 'markdown',
            input: { ...input('context'), contextualLookup: { start: 0, end: 7 } },
            error: { code: 'RATE_LIMITED', message: 'safe', retryable: true, reason: 'limited', status: 429, retryAfter: 2 },
            usage: { inputTokens: 0, outputTokens: 3 }, historyWarning: 'history-capacity', truncated: false,
            resolution: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'm1', actionId: 'translate', dictionary: true, outputRenderingFormat: 'markdown',
                effectivePreferences: { reasoning: { mode: 'budget', tokens: 0 }, temperature: 0, maxOutputTokens: 10 },
                warnings: [{ code: 'OUT_OF_RANGE', field: 'temperature', message: 'safe', min: 0, max: 1, value: '2', reason: 'bounded' }] } }
        const entry = { ...current(createQuickNavigation(source)), defaultAction: { id: 'translate', name: 'Translate' }, result: state }
        for (const object of [entry, entry.selection, entry.selection.rect, state, state.input!, state.input!.contextualLookup!, state.error!, state.usage!, state.resolution!, state.resolution!.effectivePreferences, state.resolution!.effectivePreferences.reasoning, state.resolution!.warnings[0]!, entry.defaultAction]) Object.assign(object, { extra: () => undefined })
        const copied = copyQuickEntry(entry)
        expect(JSON.stringify(copied)).not.toContain('extra')
        expect(copied.result).toEqual(copyQuickResult(state))
        state.input!.contextualLookup!.start = 2
        state.resolution!.effectivePreferences.reasoning = { mode: 'effort', value: 'high' }
        state.resolution!.warnings[0]!.message = 'changed'
        state.usage!.outputTokens = 9
        source.selection.rect.left = 20
        expect(copied.selection.rect.left).toBe(0)
        expect(copied.result.input!.contextualLookup).toEqual({ start: 0, end: 7 })
        expect(copied.result.resolution!.effectivePreferences.reasoning).toEqual({ mode: 'budget', tokens: 0 })
        expect(copied.result.resolution!.warnings[0]!.message).toBe('safe')
        expect(copied.result.usage).toEqual({ inputTokens: 0, outputTokens: 3 })
        expect(copied.result.truncated).toBe(false)
    })

    it.each(['connecting', 'streaming'] as const)('stores %s as a stopped visible fragment', status => {
        expect(copyQuickResult({ status, text: 'latest', outputRenderingFormat: 'inherit', input: input('A') })).toEqual({ status: 'cancelled', text: 'latest', outputRenderingFormat: 'inherit', input: input('A') })
    })

    it('keeps the site model only with the result it produced', () => {
        const entry = current(createQuickNavigation(content('A')))
        const named = captureQuickEntry(entry, { result: entry.result, pageModel: { providerName: 'Provider', modelId: 'm1', extra: 'private' } as never })
        expect(named.pageModel).toEqual({ providerName: 'Provider', modelId: 'm1' })
        expect(captureQuickEntry(named, { result: entry.result })).not.toHaveProperty('pageModel')
    })

    it('separates empty preparation from an old complete result still visible during Retry', () => {
        expect(copyQuickResult({ status: 'idle', text: '', outputRenderingFormat: 'inherit' }, true).status).toBe('cancelled')
        const old = { status: 'completed' as const, text: 'complete', outputRenderingFormat: 'text' as const, input: input('A') }
        expect(copyQuickResult(old, true)).toEqual(old)
    })

    it.each([undefined, false, true])('preserves the known or unknown truncated value %s', truncated => {
        const state = { status: 'completed' as const, text: 'x'.repeat(QUICK_RESULT_LIMIT), outputRenderingFormat: 'inherit' as const, ...(truncated === undefined ? {} : { truncated }) }
        expect(copyQuickResult(state)).toEqual(state)
        expect(copyQuickResult({ ...state, text: state.text + 'x' }).truncated).toBe(true)
        expect(copyQuickResult({ ...state, text: state.text + 'x' }).text).toHaveLength(QUICK_RESULT_LIMIT)
    })

    it('keeps 50 entries including current and evicts oldest before adding the 51st', () => {
        let state = createQuickNavigation(content('0'))
        for (let index = 1; index < 51; index++) state = openQuickSource(state, current(state), content(String(index)))
        expect(state.entries).toHaveLength(50)
        expect(state.entries[0]!.sourceId).toBe(1)
        expect(current(state).sourceId).toBe(50)
        expect(state.cursor).toBe(49)
    })

    it('applies the real old-text cap while excluding current from that text budget', () => {
        let state = createQuickNavigation(content('0'))
        for (let index = 1; index < 8; index++) state = openQuickSource(state, { ...current(state), result: { status: 'completed', text: 'x'.repeat(QUICK_RESULT_LIMIT), outputRenderingFormat: 'text' } }, content(String(index)))
        const oldText = state.entries.reduce((sum, entry, index) => sum + (index === state.cursor ? 0 : entry.selection.text.length + entry.result.text.length), 0)
        expect(oldText).toBeLessThanOrEqual(2_000_000)
        expect(current(state).selection.text).toBe('7')
        expect(state.entries).toHaveLength(5)
    })

    it('protects a navigation target before eviction, even when forward entries must go', () => {
        const state = twoTasks()
        const moved = moveQuickNavigation(state, current(state), 1, { maxEntries: 1, maxCachedText: 0 })
        expect(current(moved).selection.text).toBe('B')
        expect(moved.entries).toHaveLength(1)
        const limited = limitQuickNavigation(state, { maxEntries: 50, maxCachedText: 0 })
        expect(current(limited).selection.text).toBe('A')
        expect(limited.entries).toHaveLength(1)
    })

    it('branches new sources and actions, retaining old errors and discarding forward only', () => {
        const state = twoTasks()
        const changed = branchQuickAction(state, current(state), 'polish')
        expect(changed.entries.map(entry => entry.selection.text)).toEqual(['A', 'A'])
        expect(changed.entries[0]!.result.text).toBe('result A')
        expect(current(changed)).toMatchObject({ sourceId: 0, actionChoice: 'polish', result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } })
        const newSource = openQuickSource(state, current(state), content('C'))
        expect(newSource.entries.map(entry => entry.selection.text)).toEqual(['A', 'C'])
        expect(current(newSource).sourceId).toBe(2)
    })

    it('keeps a target picked on the card for this text only', () => {
        const pair = { first: 'zh-Hans', second: 'en' }, state = createQuickNavigation(content('A B'))
        const first = { ...current(state), actionChoice: 'polish', result: { status: 'completed' as const, text: 'result A', outputRenderingFormat: 'text' as const, input: input('A B') } }
        expect(branchQuickTarget(state, first, 'zh-Hans', pair)).toBe(state)
        const changed = branchQuickTarget(state, first, 'ja', pair)
        expect(changed.entries.map(entry => entry.result.text)).toEqual(['result A', ''])
        expect(changed.entries[0]!.targetChoice).toBeUndefined()
        expect(copyQuickEntry(current(changed))).toMatchObject({ targetChoice: 'ja', actionChoice: 'polish', result: { status: 'idle' } })
        expect(current(branchQuickAction(changed, current(changed), 'summarize')).targetChoice).toBe('ja')
        expect(current(branchQuickLookup(changed, current(changed), { start: 0, end: 1 })).targetChoice).toBe('ja')
        expect(current(openQuickSource(changed, current(changed), content('A B'))).targetChoice).toBeUndefined()
        // Picking the same language again before its request was sent changes nothing.
        expect(branchQuickTarget(changed, current(changed), 'ja', pair)).toBe(changed)
    })

    it('does not archive a repeated action or a Retry with the exact same request', () => {
        const state = twoTasks()
        expect(branchQuickAction(state, current(state), 'translate')).toBe(state)
        const same = acceptQuickInput(state, current(state), input('A'))
        expect(same.entries.map(entry => entry.id)).toEqual([0, 1])
        expect(same.cursor).toBe(0)
        const unstarted = createQuickNavigation(content('A'))
        expect(acceptQuickInput(unstarted, current(unstarted), input('A')).entries).toHaveLength(1)
    })

    it.each([
        { text: 'A\u0000x' }, { sourceLanguage: 'auto' as const }, { targetLanguage: 'ja' as const }, { providerId: 'p2' }, { modelId: 'm2' }, { actionId: 'polish' }, { contextualLookup: { start: 0, end: 1 } },
    ])('branches a changed actual input: %j', change => {
        const state = twoTasks()
        const nextInput = { ...input('A'), ...change }
        expect(sameQuickInput(input('A'), nextInput)).toBe(false)
        const next = acceptQuickInput(state, current(state), nextInput)
        expect(next.entries.map(entry => entry.id)).toEqual([0, 2])
        expect(current(next).sourceId).toBe(0)
        expect(current(next).result.input).toEqual(nextInput)
    })

    it('compares contextual offsets separately and copies them before storing a request branch', () => {
        const state = twoTasks()
        const range = { start: 0, end: 1 }
        const next = acceptQuickInput(state, current(state), { ...input('A'), contextualLookup: range })
        range.end = 2
        expect(current(next).result.input?.contextualLookup).toEqual({ start: 0, end: 1 })
        expect(sameQuickInput({ ...input('A'), contextualLookup: { start: 0, end: 1 } }, { ...input('A'), contextualLookup: range })).toBe(false)
    })
})
