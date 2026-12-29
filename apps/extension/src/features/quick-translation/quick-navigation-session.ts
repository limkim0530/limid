import type { AutoTargets, ContextualLookupRange, TranslationStartMessageV1 } from '@limid/contracts'
import type { SelectionWriteback } from '../selection/selection-writeback'
import type { PageContextData, PageContextSource } from '../selection/page-context-api'
import { acceptQuickInput, branchQuickAction, branchQuickLookup, branchQuickPageContext, branchQuickPart, branchQuickResultSelection, branchQuickTarget, branchQuickWordDetails, captureQuickEntry, copyQuickInput, createQuickNavigation, moveQuickNavigation, openQuickSource, sameQuickInput, updateQuickNavigation, validQuickWordDetails, type QuickNavigationEntry, type QuickNavigationState, type QuickTaskSnapshot } from './quick-navigation'
import { isQuickContextTerm, sameQuickLookup, validQuickLookup } from './quick-contextual-lookup'
import type { QuickUiContent } from './quick-ui-api'

export interface QuickTaskBinding {
    capture: () => QuickTaskSnapshot
    retire: () => void
    suspendTransient: () => void
    dismissLayer?: () => boolean
    canNavigate: () => boolean
    canLookup?: () => boolean
}
export interface QuickTaskActivation {
    readonly token: number
    readonly mode: 'new' | 'restore'
    readonly entry: QuickNavigationEntry
    current(): boolean
    register(binding: QuickTaskBinding): () => void
    beginAttempt(attempt: object): boolean
    acceptInput(input: TranslationStartMessageV1['payload'], attempt: object): boolean
    chooseAction(choice: string | undefined): boolean
    /** Translates this text again into another language; the previous result stays reachable with Back. */
    chooseTarget(language: string, pair: AutoTargets): boolean
    chooseLookup(range: ContextualLookupRange): 'opened' | 'current' | 'rejected'
    /** Translates a part of the text on its own, as ordinary text. */
    choosePart(range: ContextualLookupRange): boolean
    pageContext(): PageContextSource | null | undefined
    choosePageContext(data: PageContextData): boolean
    chooseWordDetails(input: TranslationStartMessageV1['payload']): boolean
    chooseResultSelection(input: TranslationStartMessageV1['payload'], proof: Pick<QuickTaskSnapshot['result'], 'input' | 'text'>): boolean
    changed(): void
}
export type QuickSessionChange = 'source' | 'action' | 'lookup' | 'word' | 'navigation' | 'run' | 'binding' | 'context'

/** One card owns one live binding. Entries never retain the binding or any capability. */
export function createQuickNavigationSession(content: QuickUiContent, publish: (change: QuickSessionChange) => void) {
    let state = createQuickNavigation(content)
    let closed = false
    let contextEnabled = true
    let serial = 0
    let binding: QuickTaskBinding | undefined
    // The caret writer belongs to the card, not to one entry: any completed result in it may be written.
    let writeback: SelectionWriteback | undefined = content.writeback
    // The place of the text on the page belongs to that text, not to one entry: every task with exactly this text may read
    // around it, also after Back. The source checks the page again before each preview, and nothing is sent without one.
    const pageSlot = ({ pageContext: capability, selection }: QuickUiContent, sourceId: number) => capability && { sourceId, text: selection.text, capability }
    let pageContext = pageSlot(content, 0)
    const currentPage = (): PageContextSource | undefined => {
        const { sourceId, selection } = currentEntry()
        return pageContext?.sourceId === sourceId && pageContext.text === selection.text ? pageContext.capability : undefined
    }
    const currentEntry = (): QuickNavigationEntry => {
        const entry = state.entries[state.cursor]
        if (!entry) throw new Error('The card has no active task.')
        return entry
    }
    const capture = (): QuickNavigationEntry => binding ? captureQuickEntry(currentEntry(), binding.capture()) : currentEntry()
    const retire = (): void => {
        const previous = binding
        binding = undefined
        previous?.retire()
    }
    const revoke = (): void => {
        const writer = writeback, page = pageContext
        writeback = pageContext = undefined
        writer?.revoke(); page?.capability.revoke()
    }
    let activation: QuickTaskActivation
    /** The same text with another action or target: the running request ends before the new activation starts. */
    const branchRequest = (current: () => boolean, change: (entry: QuickNavigationEntry) => QuickNavigationState): boolean => {
        if (!current() || binding && !binding.canNavigate()) return false
        const next = change(capture())
        if (next === state) return false
        retire()
        state = next
        activation = activate('new')
        publish('action')
        return true
    }

    const activate = (mode: QuickTaskActivation['mode']): QuickTaskActivation => {
        const token = ++serial
        let latestAttempt: object | undefined
        let accepted = false
        const current = (): boolean => !closed && contextEnabled && activation?.token === token
        const canLookup = (): boolean => current() && (!binding || binding.canNavigate() && binding.canLookup?.() !== false)
        return {
            token, mode, entry: currentEntry(), current,
            register(next) {
                if (!current()) return () => undefined
                binding = next
                publish('binding')
                return () => {
                    if (!current() || binding !== next) return
                    state = updateQuickNavigation(state, capture())
                    binding = undefined
                    publish('binding')
                }
            },
            beginAttempt(attempt) {
                if (!current()) return false
                latestAttempt = attempt
                accepted = false
                return true
            },
            acceptInput(input, attempt) {
                if (!current() || latestAttempt !== attempt || accepted) return false
                const entry = currentEntry()
                if (entry.contextualLookup && (input.text !== entry.selection.text || input.actionId !== 'translate' || !sameQuickLookup(input.contextualLookup, entry.contextualLookup))) return false
                if (entry.derivedInput && !sameQuickInput(copyQuickInput({ ...entry.derivedInput,
                    ...(!entry.derivedInput.wordLookup ? { autoTargets: input.autoTargets,
                        providerId: entry.derivedInput.providerId ?? input.providerId, modelId: entry.derivedInput.modelId ?? input.modelId } : {}) }), input)) return false
                accepted = true
                state = acceptQuickInput(state, capture(), input)
                publish('run')
                return true
            },
            chooseAction: choice => branchRequest(current, entry => branchQuickAction(state, entry, choice)),
            chooseTarget: (language, pair) => branchRequest(current, entry => branchQuickTarget(state, entry, language, pair)),
            chooseLookup(range) {
                if (!canLookup() || !validQuickLookup(currentEntry().selection.text, range)) return 'rejected'
                if (sameQuickLookup(currentEntry().contextualLookup, range)) return 'current'
                const next = branchQuickLookup(state, capture(), range)
                retire()
                state = next
                activation = activate('new')
                publish('lookup')
                return 'opened'
            },
            choosePart: range => canLookup() && validQuickLookup(currentEntry().selection.text, range)
                && branchRequest(current, entry => branchQuickPart(state, entry, range)),
            pageContext() {
                if (!current()) return
                const entry = currentEntry()
                if (entry.contextualLookup || entry.derivedInput || entry.selectionTruncated || !isQuickContextTerm(entry.selection.text)) return
                return currentPage() ?? null
            },
            choosePageContext(data) {
                if (!canLookup() || !currentPage()) return false
                const next = branchQuickPageContext(state, capture(), data)
                if (next === state) return false
                retire()
                state = next
                activation = activate('new')
                publish('lookup')
                return true
            },
            chooseWordDetails(input) {
                if (!canLookup() || !validQuickWordDetails(input)) return false
                const next = branchQuickWordDetails(state, capture(), input)
                retire()
                state = next
                activation = activate('new')
                publish('word')
                return true
            },
            chooseResultSelection(input, proof) {
                if (!canLookup()) return false
                const entry = capture(), result = entry.result
                if (result.text !== proof.text || !!result.input !== !!proof.input || result.input && proof.input && !sameQuickInput(result.input, proof.input)) return false
                const next = branchQuickResultSelection(state, entry, input)
                if (next === state) return false
                retire()
                state = next
                activation = activate('new')
                publish('word')
                return true
            },
            changed() { if (current()) publish('binding') },
        }
    }
    activation = activate('new')
    const canNavigate = (direction: -1 | 1): boolean => !closed && contextEnabled && !!state.entries[state.cursor + direction] && (!binding || binding.canNavigate())
    return {
        getState: () => state,
        getActivation: () => activation,
        getWriteback: () => !closed && contextEnabled ? writeback : undefined,
        isControlContent: () => !closed && currentEntry().control,
        canNavigate,
        navigate: (direction: -1 | 1): boolean => {
            if (!canNavigate(direction)) return false
            const next = moveQuickNavigation(state, capture(), direction)
            retire()
            state = next
            activation = activate('restore')
            publish('navigation')
            return true
        },
        openSource(next: QuickUiContent): boolean {
            if (closed || !contextEnabled) return false
            const nextState = openQuickSource(state, capture(), next)
            retire()
            revoke()
            state = nextState
            writeback = next.writeback
            pageContext = pageSlot(next, currentEntry().sourceId)
            activation = activate('new')
            publish('source')
            return true
        },
        setContextEnabled(enabled: boolean): void {
            if (closed || enabled === contextEnabled) return
            state = updateQuickNavigation(state, capture())
            retire()
            revoke()
            contextEnabled = enabled
            activation = activate('restore')
            publish('context')
        },
        dismissLayer: () => !closed && binding?.dismissLayer?.(),
        suspendTransient(): void { if (!closed) binding?.suspendTransient() },
        close(): void {
            if (closed) return
            closed = true
            retire()
            revoke()
            state = { ...state, entries: [], cursor: 0 }
        },
    }
}
