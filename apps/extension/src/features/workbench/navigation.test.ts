import { describe, expect, it } from 'vitest'
import { clearNavigation, createNavigation, editNavigation, moveNavigation, openNavigation, sameTask, updateNavigation, type NavigationState } from './navigation'
import type { WorkbenchEntry } from './snapshot'

const entry = (text: string, result = text + ' result'): WorkbenchEntry => ({
    form: { text, sourceLanguage: 'auto', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'translate' },
    result: { outputRenderingFormat: 'inherit' as const, status: result ? 'completed' : 'idle', text: result },
})
const current = (state: NavigationState): WorkbenchEntry => state.entries[state.cursor]!
const open = (state: NavigationState, next: WorkbenchEntry): NavigationState => openNavigation(state, current(state), next)

describe('workbench memory navigation', () => {
    it('restores A and B with their own input and terminal result', () => {
        let state = open(createNavigation(entry('A')), entry('B'))
        state = moveNavigation(state, current(state), -1)
        expect(current(state)).toMatchObject(entry('A'))
        state = moveNavigation(state, current(state), 1)
        expect(current(state)).toMatchObject(entry('B'))
        expect(state.entries).toHaveLength(2)
    })

    it('discards B after backing to A and editing C, then updates one draft', () => {
        let state = open(createNavigation(entry('A')), entry('B'))
        state = moveNavigation(state, current(state), -1)
        state = editNavigation(state, current(state), entry('C').form)
        state = editNavigation(state, current(state), entry('C typed').form)
        expect(state.entries.map((item) => item.form.text)).toEqual(['A', 'C typed'])
        expect(current(state).result).toEqual({ outputRenderingFormat: 'inherit' as const, status: 'idle', text: '' })
        expect(moveNavigation(state, current(state), 1)).toBe(state)
    })

    it.each(['failed', 'cancelled', 'completed'] as const)('archives a %s task even without output on the first actual edit', (status) => {
        const old = { ...entry('A'), result: { status, text: '', outputRenderingFormat: 'inherit' as const } }
        let state = createNavigation(old)
        state = editNavigation(state, old, { ...old.form, text: 'B' })
        state = editNavigation(state, current(state), { ...old.form, text: 'B continued' })
        expect(state.entries).toHaveLength(2)
        expect(state.entries[0]?.result.status).toBe(status)
    })

    it('does not archive empty initial state, individual keystrokes, deltas or retries', () => {
        let state = createNavigation(entry('', ''))
        state = editNavigation(state, current(state), entry('A').form)
        state = editNavigation(state, current(state), entry('A typed').form)
        state = updateNavigation(state, { ...current(state), result: { outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'partial' } })
        state = updateNavigation(state, { ...current(state), result: { outputRenderingFormat: 'inherit' as const, status: 'completed', text: 'done', truncated: false } })
        state = updateNavigation(state, { ...current(state), result: { outputRenderingFormat: 'inherit' as const, status: 'completed', text: 'retry result' } })
        expect(state.entries).toHaveLength(1)
        expect(current(state).result.text).toBe('retry result')
        expect(open(createNavigation(entry('', '')), entry('history')).entries).toHaveLength(1)
    })

    it.each(['text', 'sourceLanguage', 'targetLanguage', 'providerId', 'modelId', 'actionId'] as const)('includes %s in task identity', (field) => {
        const first = entry('same')
        const changed = { ...first.form, [field]: 'different' }
        expect(sameTask(first.form, changed)).toBe(false)
        const state = editNavigation(createNavigation(first), first, changed)
        expect(state.entries).toHaveLength(2)
    })

    it('compares fields instead of ambiguous concatenated keys', () => {
        const form = entry('same').form
        expect(sameTask({ ...form, providerId: 'a|b', modelId: 'c' }, { ...form, providerId: 'a', modelId: 'b|c' })).toBe(false)
    })

    it('opens an identical task once and replaces the metadata with the same saved result', () => {
        const first = entry('A')
        const state = open(createNavigation(first), { ...first, result: { ...first.result, truncated: true } })
        expect(state.entries).toHaveLength(1)
        expect(current(state).result.truncated).toBe(true)
    })

    it('clears into one empty draft, preserves selections and can recover the old task', () => {
        const old = entry('A')
        let state = clearNavigation(createNavigation(old), old)
        expect(current(state).form).toEqual({ ...old.form, text: '' })
        state = clearNavigation(state, current(state))
        expect(state.entries).toHaveLength(2)
        state = moveNavigation(state, current(state), -1)
        expect(current(state)).toMatchObject(old)
    })

    it('drops the forward branch when clearing or opening another task', () => {
        let state = open(createNavigation(entry('A')), entry('B'))
        state = moveNavigation(state, current(state), -1)
        expect(clearNavigation(state, current(state)).entries.map((item) => item.form.text)).toEqual(['A', ''])
        expect(open(state, entry('C')).entries.map((item) => item.form.text)).toEqual(['A', 'C'])
    })

    it('evicts oldest entries at the count limit and adjusts the cursor', () => {
        const budget = { maxEntries: 3, maxCachedText: 1_000 }
        let state = createNavigation(entry('A'))
        for (const text of ['B', 'C', 'D']) state = openNavigation(state, current(state), entry(text), budget)
        expect(state.entries.map((item) => item.form.text)).toEqual(['B', 'C', 'D'])
        expect(state.cursor).toBe(2)
        state = moveNavigation(state, current(state), -1, budget)
        expect(current(state).form.text).toBe('C')
    })

    it('counts UTF-16 source and result units, excludes the current entry and protects a navigation target', () => {
        const budget = { maxEntries: 50, maxCachedText: 6 }
        const large = entry('x'.repeat(100))
        let state = open(createNavigation(entry('😀', '1234')), large)
        state = updateNavigation(state, current(state), budget)
        expect(state.entries).toHaveLength(2) // 2 UTF-16 source units + 4 result units.
        state = moveNavigation(state, current(state), -1, budget)
        expect(current(state).form.text).toBe('😀')
        expect(state.entries).toHaveLength(1) // The oversized former current is now old cache.
        expect(state.cursor).toBe(0)
        const target = moveNavigation(open(createNavigation(large), entry('small')), entry('small'), -1, budget)
        expect(current(target).form.text).toHaveLength(100)
    })

    it('copies cached data so later mutation cannot rewrite another entry', () => {
        const first = entry('A')
        const state = createNavigation(first)
        first.form.text = 'mutated'
        first.result.text = 'mutated result'
        expect(current(state).form.text).toBe('A')
        expect(current(state).result.text).toBe('A result')
    })
})
