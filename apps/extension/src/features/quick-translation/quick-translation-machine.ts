import type { PublicError } from '@limid/contracts'
import type { SelectionSnapshot } from '../selection/selection-snapshot'

export type QuickTranslationState =
    | { status: 'idle'; selection: SelectionSnapshot }
    | { status: 'connecting'; requestId: string; selection: SelectionSnapshot }
    | { status: 'streaming'; requestId: string; selection: SelectionSnapshot; text: string }
    | { status: 'completed'; requestId: string; selection: SelectionSnapshot; text: string }
    | { status: 'failed'; requestId: string; selection: SelectionSnapshot; text: string; error: PublicError }
    | { status: 'cancelled'; requestId: string; selection: SelectionSnapshot; text: string }

export type QuickTranslationAction =
    | { type: 'start'; requestId: string }
    | { type: 'started'; requestId: string }
    | { type: 'delta'; requestId: string; text: string }
    | { type: 'completed'; requestId: string; text: string }
    | { type: 'failed'; requestId: string; error: PublicError }
    | { type: 'cancelled'; requestId: string }
    | { type: 'reset' }

/**
 * Explicit state machine for the Quick UI.
 *
 * Illegal transitions and events for a different requestId return the same
 * state object so React skips re-rendering.
 */
export function quickTranslationReducer(state: QuickTranslationState, action: QuickTranslationAction): QuickTranslationState {
    if (action.type === 'reset') {
        return { status: 'idle', selection: state.selection }
    }
    if (action.type === 'start') {
        if (state.status === 'connecting' || state.status === 'streaming') {
            return state
        }
        return { status: 'connecting', requestId: action.requestId, selection: state.selection }
    }
    if (state.status === 'idle' || state.requestId !== action.requestId) {
        return state
    }
    switch (action.type) {
        case 'started':
            return state.status === 'connecting' ? { status: 'streaming', requestId: state.requestId, selection: state.selection, text: '' } : state
        case 'delta':
            if (state.status === 'connecting') {
                return { status: 'streaming', requestId: state.requestId, selection: state.selection, text: action.text }
            }
            if (state.status === 'streaming') {
                return { ...state, text: state.text + action.text }
            }
            return state
        case 'completed':
            if (state.status === 'connecting' || state.status === 'streaming') {
                return { status: 'completed', requestId: state.requestId, selection: state.selection, text: action.text }
            }
            return state
        case 'failed':
            if (state.status === 'connecting' || state.status === 'streaming') {
                return {
                    status: 'failed',
                    requestId: state.requestId,
                    selection: state.selection,
                    text: state.status === 'streaming' ? state.text : '',
                    error: action.error,
                }
            }
            return state
        case 'cancelled':
            if (state.status === 'connecting' || state.status === 'streaming') {
                return {
                    status: 'cancelled',
                    requestId: state.requestId,
                    selection: state.selection,
                    text: state.status === 'streaming' ? state.text : '',
                }
            }
            return state
    }
}

export function isBusy(state: QuickTranslationState): boolean {
    return state.status === 'connecting' || state.status === 'streaming'
}
