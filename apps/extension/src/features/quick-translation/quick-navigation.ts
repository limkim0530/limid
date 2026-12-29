import type { AutoTargets, ContextualLookupRange, TranslationStartMessageV1 } from '@limid/contracts'
import type { SelectionSnapshot } from '../selection/selection-snapshot'
import type { PageContextData } from '../selection/page-context-api'
import type { RestorableTranslationState, TranslationViewState } from '../translation/use-translation'
import type { QuickUiContent } from './quick-ui-api'
import { isWordLookupTerm } from '@limid/core/word-lookup'
import { isQuickContextTerm, sameQuickLookup, validQuickLookup } from './quick-contextual-lookup'
import type { PageModel } from '../translation/page-model'
import { validResultSelectionInput } from '../translation/result-selection-input'

/** Mirrors the contracts result limit without bringing schemas into the injected UI. */
export const QUICK_RESULT_LIMIT = 400_000
export const QUICK_NAVIGATION_BUDGET = { maxEntries: 50, maxCachedText: 2_000_000 }
type Input = TranslationStartMessageV1['payload']

export interface QuickNavigationEntry {
    id: number
    sourceId: number
    selection: SelectionSnapshot
    control: boolean
    selectionTruncated: boolean
    actionChoice?: string
    /** Target language picked on the card: `auto` or a language. It belongs to this text only. */
    targetChoice?: string
    contextualLookup?: ContextualLookupRange
    derivedInput?: Input
    defaultAction?: { id: string; name: string }
    /** The site's own model, when it produced this result. */
    pageModel?: PageModel
    result: RestorableTranslationState
}
export interface QuickNavigationState {
    entries: QuickNavigationEntry[]
    cursor: number
    nextEntryId: number
    nextSourceId: number
}
export type QuickTaskSnapshot = Pick<QuickNavigationEntry, 'result' | 'defaultAction' | 'pageModel'>

/** A field whitelist, including for nested objects. Optional unknown values stay unknown. */
function pick<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
    const result = {} as Pick<T, K>
    for (const key of keys) if (source[key] !== undefined) result[key] = source[key]
    return result
}

export function copyQuickInput(input: Input): Input {
    return { ...pick(input, ['text', 'sourceLanguage', 'targetLanguage', 'providerId', 'modelId', 'actionId']),
        ...(input.targetLanguage === 'auto' && input.autoTargets ? { autoTargets: pick(input.autoTargets, ['first', 'second']) } : {}),
        ...(input.wordLookup === 'details' && input.lookupSourceLanguage ? { lookupSourceLanguage: input.lookupSourceLanguage } : {}),
        ...(input.contextualLookup === undefined ? {} : { contextualLookup: pick(input.contextualLookup, ['start', 'end']) }),
        ...(input.wordLookup === 'details' ? { wordLookup: 'details' } : {}) }
}

export function sameQuickInput(a: Input, b: Input): boolean {
    return a.text === b.text && a.sourceLanguage === b.sourceLanguage && a.targetLanguage === b.targetLanguage
        && a.autoTargets?.first === b.autoTargets?.first && a.autoTargets?.second === b.autoTargets?.second
        && a.lookupSourceLanguage === b.lookupSourceLanguage
        && a.providerId === b.providerId && a.modelId === b.modelId && a.actionId === b.actionId
        && a.contextualLookup?.start === b.contextualLookup?.start && a.contextualLookup?.end === b.contextualLookup?.end
        && a.wordLookup === b.wordLookup
}

export function copyQuickResult(state: TranslationViewState, preparing = false): RestorableTranslationState {
    const result: RestorableTranslationState = {
        ...pick(state, ['text', 'outputRenderingFormat', 'historyId', 'historyWarning', 'truncated']),
        status: state.status === 'connecting' || state.status === 'streaming' || (preparing && state.status === 'idle' && !state.input) ? 'cancelled' : state.status,
        text: state.text.slice(0, QUICK_RESULT_LIMIT),
        ...(state.text.length > QUICK_RESULT_LIMIT ? { truncated: true } : {}),
        ...(state.input === undefined ? {} : { input: copyQuickInput(state.input) }),
        ...(state.error === undefined ? {} : { error: pick(state.error, ['code', 'message', 'retryable', 'status', 'reason', 'retryAfter']) }),
        ...(state.usage === undefined ? {} : { usage: pick(state.usage, ['inputTokens', 'outputTokens']) }),
        ...(state.language === undefined ? {} : { language: pick(state.language, ['targetLanguage', 'sourceLanguage', 'sourceKind', 'reason']) }),
    }
    if (state.resolution) {
        const { effectivePreferences: preferences } = state.resolution
        const reasoning = preferences.reasoning
        result.resolution = {
            language: pick(state.resolution.language, ['targetLanguage', 'sourceLanguage', 'sourceKind', 'reason']),
            ...pick(state.resolution, ['providerId', 'modelId', 'actionId', 'outputRenderingFormat', 'dictionary']),
            effectivePreferences: { ...pick(preferences, ['temperature', 'maxOutputTokens']), reasoning: reasoning.mode === 'effort' ? { mode: reasoning.mode, value: reasoning.value }
                : reasoning.mode === 'budget' ? { mode: reasoning.mode, tokens: reasoning.tokens } : { mode: reasoning.mode } },
            warnings: state.resolution.warnings.map(warning => pick(warning, ['code', 'field', 'message', 'reason', 'min', 'max', 'value'])),
        }
    }
    return result
}

export function copyQuickEntry(entry: QuickNavigationEntry): QuickNavigationEntry {
    return {
        ...pick(entry, ['id', 'sourceId', 'control', 'selectionTruncated', 'actionChoice', 'targetChoice']),
        selection: { text: entry.selection.text, capturedAt: entry.selection.capturedAt,
            rect: pick(entry.selection.rect, ['left', 'top', 'right', 'bottom', 'width', 'height']) },
        ...(entry.defaultAction === undefined ? {} : { defaultAction: pick(entry.defaultAction, ['id', 'name']) }),
        ...(entry.pageModel === undefined ? {} : { pageModel: pick(entry.pageModel, ['providerName', 'modelId']) }),
        ...(entry.contextualLookup === undefined ? {} : { contextualLookup: pick(entry.contextualLookup, ['start', 'end']) }),
        ...(entry.derivedInput === undefined ? {} : { derivedInput: copyQuickInput(entry.derivedInput) }),
        result: copyQuickResult(entry.result),
    }
}

export function captureQuickEntry(entry: QuickNavigationEntry, snapshot: QuickTaskSnapshot): QuickNavigationEntry {
    const next = { ...entry, result: snapshot.result }
    delete next.defaultAction
    if (snapshot.defaultAction) next.defaultAction = snapshot.defaultAction
    delete next.pageModel
    if (snapshot.pageModel) next.pageModel = snapshot.pageModel
    return copyQuickEntry(next)
}

function newSource(content: QuickUiContent, id: number, sourceId: number): QuickNavigationEntry {
    return copyQuickEntry({ id, sourceId, selection: content.selection, control: !!content.control,
        selectionTruncated: content.truncated === true, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } })
}

export function createQuickNavigation(content: QuickUiContent): QuickNavigationState {
    return { entries: [newSource(content, 0, 0)], cursor: 0, nextEntryId: 1, nextSourceId: 1 }
}

/** The target must already be current before enforcing the old-text budget. */
export function limitQuickNavigation(state: QuickNavigationState, budget = QUICK_NAVIGATION_BUDGET): QuickNavigationState {
    const entries = [...state.entries]
    let cursor = state.cursor
    let cachedText = entries.reduce((sum, entry, index) => sum + (index === cursor ? 0 : entry.selection.text.length + entry.result.text.length), 0)
    while (entries.length > Math.max(1, budget.maxEntries) || cachedText > Math.max(0, budget.maxCachedText)) {
        const index = cursor === 0 ? 1 : 0
        const entry = entries[index]
        if (!entry) break
        cachedText -= entry.selection.text.length + entry.result.text.length
        entries.splice(index, 1)
        if (index < cursor) cursor -= 1
    }
    return { ...state, entries, cursor }
}

function replaceCurrent(state: QuickNavigationState, current: QuickNavigationEntry): QuickNavigationState {
    const entries = [...state.entries]
    entries[state.cursor] = copyQuickEntry(current)
    return { ...state, entries }
}

function branch(state: QuickNavigationState, entry: QuickNavigationEntry, budget = QUICK_NAVIGATION_BUDGET): QuickNavigationState {
    const entries = [...state.entries.slice(0, state.cursor + 1), copyQuickEntry({ ...entry, id: state.nextEntryId })]
    return limitQuickNavigation({ ...state, entries, cursor: entries.length - 1, nextEntryId: state.nextEntryId + 1 }, budget)
}

export function updateQuickNavigation(state: QuickNavigationState, current: QuickNavigationEntry, budget = QUICK_NAVIGATION_BUDGET): QuickNavigationState {
    return limitQuickNavigation(replaceCurrent(state, current), budget)
}

export function openQuickSource(state: QuickNavigationState, current: QuickNavigationEntry, content: QuickUiContent, budget = QUICK_NAVIGATION_BUDGET): QuickNavigationState {
    return branch({ ...replaceCurrent(state, current), nextSourceId: state.nextSourceId + 1 }, newSource(content, state.nextEntryId, state.nextSourceId), budget)
}

export function branchQuickAction(state: QuickNavigationState, current: QuickNavigationEntry, actionChoice: string | undefined): QuickNavigationState {
    const actual = (choice: string | undefined): string => choice ?? current.defaultAction?.id ?? 'translate'
    if (!current.contextualLookup && actual(actionChoice) === actual(current.actionChoice)) return state
    const next: QuickNavigationEntry = { ...current, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }
    delete next.actionChoice
    delete next.contextualLookup
    delete next.derivedInput
    if (actionChoice !== undefined) next.actionChoice = actionChoice
    return branch(replaceCurrent(state, current), next)
}

/** The same text and action in another language. A derived task keeps its own request, so the choice goes into that as well. */
export function branchQuickTarget(state: QuickNavigationState, current: QuickNavigationEntry, targetChoice: string, autoTargets: AutoTargets): QuickNavigationState {
    if ((current.result.input?.targetLanguage ?? current.targetChoice) === targetChoice) return state
    return branch(replaceCurrent(state, current), { ...current, targetChoice,
        ...(current.derivedInput ? { derivedInput: copyQuickInput({ ...current.derivedInput, targetLanguage: targetChoice, autoTargets }) } : {}),
        result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } })
}

/** A derived task keeps its own request here as well, so the range goes into that. */
export function branchQuickLookup(state: QuickNavigationState, current: QuickNavigationEntry, range: ContextualLookupRange): QuickNavigationState {
    if (!validQuickLookup(current.selection.text, range) || sameQuickLookup(current.contextualLookup, range)) return state
    return branch(replaceCurrent(state, current), { ...current, actionChoice: 'translate', contextualLookup: range,
        ...(current.derivedInput ? { derivedInput: { ...current.derivedInput, wordLookup: undefined, contextualLookup: range } } : {}),
        result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } })
}

/** Only approved plain data enters the stack; the current source proof is a session concern. */
export function branchQuickPageContext(state: QuickNavigationState, current: QuickNavigationEntry, data: PageContextData): QuickNavigationState {
    if (current.contextualLookup || current.derivedInput || current.selectionTruncated || current.result.truncated || !isQuickContextTerm(current.selection.text)
        || typeof data.text !== 'string' || data.text.length > 4000 || Array.from(data.text).length > 2000
        || !data.contextualLookup || !validQuickLookup(data.text, data.contextualLookup)
        || data.text.slice(data.contextualLookup.start, data.contextualLookup.end) !== current.selection.text) return state
    return branchQuickText(state, current, data.text, { contextualLookup: data.contextualLookup })
}

/** A part of the text on its own, as ordinary text. In a derived task it keeps the languages and the model of that task. */
export function branchQuickPart(state: QuickNavigationState, current: QuickNavigationEntry, range: ContextualLookupRange): QuickNavigationState {
    const text = current.selection.text.slice(range.start, range.end)
    return branchQuickText(state, current, text, current.derivedInput
        ? { derivedInput: { ...current.derivedInput, text, wordLookup: undefined, contextualLookup: undefined } } : {})
}

export function validQuickWordDetails(input: Input): boolean {
    return input.wordLookup === 'details' && input.actionId === 'translate' && !!input.providerId && !!input.modelId
        && input.contextualLookup === undefined && input.settingsRevision === undefined && isWordLookupTerm(input.text)
}

export function branchQuickWordDetails(state: QuickNavigationState, current: QuickNavigationEntry, input: Input): QuickNavigationState {
    if (!validQuickWordDetails(input)) return state
    return branchQuickText(state, current, input.text, { derivedInput: input })
}

export function branchQuickResultSelection(state: QuickNavigationState, current: QuickNavigationEntry, input: Input): QuickNavigationState {
    if (current.result.status !== 'completed' || !validResultSelectionInput(input)) return state
    // Words picked from a result choose their own direction; every other new text follows the current choice.
    return branchQuickText(state, current, input.text, { derivedInput: input }, false)
}

function branchQuickText(state: QuickNavigationState, current: QuickNavigationEntry, text: string,
    task: Pick<QuickNavigationEntry, 'contextualLookup' | 'derivedInput'>, keepTarget = true): QuickNavigationState {
    return branch(replaceCurrent(state, current), {
        id: current.id, sourceId: current.sourceId, selection: { ...current.selection, text },
        control: false, selectionTruncated: false, actionChoice: 'translate', ...task,
        ...(keepTarget && current.targetChoice !== undefined ? { targetChoice: current.targetChoice } : {}),
        result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' },
    })
}

/** New request defaults may branch, but never change the activation which is about to send. */
export function acceptQuickInput(state: QuickNavigationState, current: QuickNavigationEntry, input: Input): QuickNavigationState {
    const saved = replaceCurrent(state, current)
    if (current.result.input && !sameQuickInput(current.result.input, input)) {
        return branch(saved, { ...current, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit', input: copyQuickInput(input) } })
    }
    return limitQuickNavigation(saved)
}

export function moveQuickNavigation(state: QuickNavigationState, current: QuickNavigationEntry, direction: -1 | 1, budget = QUICK_NAVIGATION_BUDGET): QuickNavigationState {
    const cursor = state.cursor + direction
    if (!state.entries[cursor]) return state
    return limitQuickNavigation({ ...replaceCurrent(state, current), cursor }, budget)
}
