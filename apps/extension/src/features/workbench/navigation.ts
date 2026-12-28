import { sameContextualLookup } from '@limid/contracts'
import type { WorkbenchEntry, WorkbenchForm } from './snapshot'

export interface NavigationEntry extends WorkbenchEntry { id: number }
export interface NavigationState {
    entries: NavigationEntry[]
    cursor: number
    nextId: number
    /** An untouched empty starting point must not add a back target. */
    initial: boolean
}
export interface NavigationBudget { maxEntries: number; maxCachedText: number }
export const NAVIGATION_BUDGET: NavigationBudget = { maxEntries: 50, maxCachedText: 2_000_000 }

export function sameTask(a: WorkbenchForm, b: WorkbenchForm): boolean {
    return a.text === b.text && a.sourceLanguage === b.sourceLanguage && a.targetLanguage === b.targetLanguage
        && a.autoTargets?.first === b.autoTargets?.first && a.autoTargets?.second === b.autoTargets?.second
        && a.lookupSourceLanguage === b.lookupSourceLanguage
        && a.providerId === b.providerId && a.modelId === b.modelId && a.actionId === b.actionId
        && sameContextualLookup(a.contextualLookup, b.contextualLookup) && a.wordLookup === b.wordLookup
}

const blank = (entry: WorkbenchEntry): boolean => !entry.form.text && !entry.result.text && entry.result.status === 'idle'
const copy = (entry: WorkbenchEntry, id: number): NavigationEntry => ({ ...structuredClone(entry), id })

export function createNavigation(entry: WorkbenchEntry): NavigationState {
    return { entries: [copy(entry, 0)], cursor: 0, nextId: 1, initial: blank(entry) }
}

/** Evict the earliest old entries, including forward entries, while always keeping the displayed task. */
export function limitNavigation(state: NavigationState, budget = NAVIGATION_BUDGET): NavigationState {
    const entries = [...state.entries]
    let cursor = state.cursor
    let cachedText = entries.reduce((total, entry, index) => total + (index === cursor ? 0 : entry.form.text.length + entry.result.text.length), 0)
    while (entries.length > Math.max(1, budget.maxEntries) || cachedText > Math.max(0, budget.maxCachedText)) {
        const index = cursor === 0 ? 1 : 0
        const entry = entries[index]
        if (!entry) break
        cachedText -= entry.form.text.length + entry.result.text.length
        entries.splice(index, 1)
        if (index < cursor) cursor -= 1
    }
    return { ...state, entries, cursor }
}

function replaceCurrent(state: NavigationState, current: WorkbenchEntry): NavigationState {
    const entries = [...state.entries]
    entries[state.cursor] = copy(current, entries[state.cursor]?.id ?? state.nextId)
    return { ...state, entries, initial: state.initial && blank(current) }
}

export function updateNavigation(state: NavigationState, current: WorkbenchEntry, budget = NAVIGATION_BUDGET): NavigationState {
    return limitNavigation(replaceCurrent(state, current), budget)
}

function branch(state: NavigationState, entry: WorkbenchEntry, budget: NavigationBudget): NavigationState {
    const entries = [...state.entries.slice(0, state.cursor + 1), copy(entry, state.nextId)]
    return limitNavigation({ entries, cursor: entries.length - 1, nextId: state.nextId + 1, initial: false }, budget)
}

/** First editing a terminal task archives it; subsequent edits update one idle draft. */
export function editNavigation(state: NavigationState, current: WorkbenchEntry, form: WorkbenchForm, budget = NAVIGATION_BUDGET, keepCompletedResult = false): NavigationState {
    return editDraft(state, current, form, budget, keepCompletedResult && current.result.status === 'completed' && current.result.input !== undefined)
}

/** Applying defaults keeps completed results and readable stopped/failed fragments in memory. */
export function applyDefaultsNavigation(state: NavigationState, current: WorkbenchEntry, form: WorkbenchForm, budget = NAVIGATION_BUDGET): NavigationState {
    const retain = current.result.input !== undefined && (current.result.status === 'completed'
        || !!current.result.text && (current.result.status === 'cancelled' || current.result.status === 'failed'))
    return editDraft(state, current, form, budget, retain)
}

function editDraft(state: NavigationState, current: WorkbenchEntry, form: WorkbenchForm, budget: NavigationBudget, retain: boolean): NavigationState {
    if (sameTask(current.form, form)) return updateNavigation(state, current, budget)
    const saved = replaceCurrent(state, current)
    const draft: WorkbenchEntry = retain ? { form, result: structuredClone(current.result), unrunDraft: true } : { form, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }
    if (current.result.status !== 'idle' && !current.unrunDraft) return branch(saved, draft, budget)
    return limitNavigation(replaceCurrent({ ...saved, entries: saved.entries.slice(0, saved.cursor + 1) }, draft), budget)
}

export function openNavigation(state: NavigationState, current: WorkbenchEntry, entry: WorkbenchEntry, budget = NAVIGATION_BUDGET): NavigationState {
    const saved = replaceCurrent(state, current)
    if (sameTask(current.form, entry.form) && current.result.text === entry.result.text && current.result.status === entry.result.status) {
        return updateNavigation(saved, entry, budget)
    }
    if (saved.initial) return limitNavigation(replaceCurrent(saved, entry), budget)
    return branch(saved, entry, budget)
}

export function clearNavigation(state: NavigationState, current: WorkbenchEntry, budget = NAVIGATION_BUDGET): NavigationState {
    if (!current.form.text && !current.result.text) return updateNavigation(state, current, budget)
    const form = { ...current.form, text: '' }
    delete form.contextualLookup
    delete form.wordLookup
    return branch(replaceCurrent(state, current), { form, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }, budget)
}

export function moveNavigation(state: NavigationState, current: WorkbenchEntry, direction: -1 | 1, budget = NAVIGATION_BUDGET): NavigationState {
    const cursor = state.cursor + direction
    if (!state.entries[cursor]) return state
    // Apply the budget after moving: the target is now the protected current entry.
    return limitNavigation({ ...replaceCurrent(state, current), cursor }, budget)
}
