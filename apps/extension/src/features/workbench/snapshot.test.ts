import { MAX_HISTORY_RESULT_LENGTH, workbenchSnapshotSchema, type HistoryItemV1 } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { fromHistoryItem, fromWorkbenchSnapshot, restorableResult, toWorkbenchSnapshot, workbenchForm } from './snapshot'

const form = { text: 'Original <script>literal</script>\nnext', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'old', modelId: 'old-model', actionId: 'polish' }
const snapshot = { outputRenderingFormat: 'inherit' as const, ...form, result: 'Saved result', status: 'completed' as const }

describe('workbench snapshot boundaries', () => {
    it('retains and independently copies range provenance through forms, stopped windows and History', () => {
        const source = { ...form, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8 } }
        const copiedForm = workbenchForm(source)
        const entry = fromWorkbenchSnapshot({ outputRenderingFormat: 'inherit' as const, ...source, result: 'Context meaning', status: 'completed', resultTruncated: false })
        expect(entry.form.contextualLookup).not.toBe(source.contextualLookup)
        expect(entry.result.input?.contextualLookup).not.toBe(entry.form.contextualLookup)
        source.contextualLookup.end = 12
        expect(copiedForm.contextualLookup).toEqual({ start: 4, end: 8 })
        expect(entry.result.input?.contextualLookup).toEqual({ start: 4, end: 8 })
        const saved = toWorkbenchSnapshot({ ...entry.form, providerId: 'fallback' }, { ...entry.result, status: 'streaming' })
        expect(saved).toMatchObject({ outputRenderingFormat: 'inherit' as const, providerId: 'old', status: 'cancelled', contextualLookup: { start: 4, end: 8 }, result: 'Context meaning' })
        expect(saved.contextualLookup).not.toBe(entry.result.input?.contextualLookup)
        const item: HistoryItemV1 = { outputRenderingFormat: 'inherit', favorite: true, schemaVersion: 1, id: 'context', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, ...entry.form, actionId: 'translate', providerId: 'old', modelId: 'old-model', actionName: 'Translate', providerName: 'Provider', result: 'Context meaning', surface: 'workbench' }
        expect(fromHistoryItem(item).result).toMatchObject({ historyId: 'context', input: { contextualLookup: { start: 4, end: 8 } } })
    })
    it('retains the current warning only in memory and excludes history-private metadata from window snapshots', () => {
        const state = { outputRenderingFormat: 'inherit' as const, status: 'completed' as const, text: 'usable', input: form, historyWarning: 'history-capacity' as const, truncated: true }
        expect(restorableResult(state).historyWarning).toBe('history-capacity')
        const saved = toWorkbenchSnapshot(form, state)
        expect(saved).not.toHaveProperty('historyWarning')
        expect(saved).not.toHaveProperty('favoriteKey')
        expect(fromWorkbenchSnapshot(saved).result.historyWarning).toBeUndefined()
    })
    it.each([true, false, undefined])('preserves %s truncation through restoration and serialization', (resultTruncated) => {
        const saved = { ...snapshot, ...(resultTruncated === undefined ? {} : { resultTruncated }) }
        const entry = fromWorkbenchSnapshot(workbenchSnapshotSchema.parse(saved))
        expect(entry.result.truncated).toBe(resultTruncated)
        expect(toWorkbenchSnapshot(entry.form, entry.result)).toEqual(saved)
        expect(entry.result.resolution).toBeUndefined()
        expect(entry.result.error).toBeUndefined()
    })

    it.each(['connecting', 'streaming'] as const)('normalizes %s to stopped and retains partial output', (status) => {
        const state = { status, text: 'partial', input: form, outputRenderingFormat: 'inherit' as const }
        expect(restorableResult(state)).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'partial', input: form })
        expect(toWorkbenchSnapshot(form, state).status).toBe('cancelled')
    })

    it('marks a result shortened at the snapshot limit as truncated', () => {
        const state = { outputRenderingFormat: 'inherit' as const, status: 'completed' as const, text: 'x'.repeat(MAX_HISTORY_RESULT_LENGTH + 1), truncated: false }
        expect(restorableResult(state).text).toHaveLength(MAX_HISTORY_RESULT_LENGTH)
        expect(restorableResult(state).truncated).toBe(true)
        expect(toWorkbenchSnapshot(form, state)).toMatchObject({ resultTruncated: true, result: 'x'.repeat(MAX_HISTORY_RESULT_LENGTH) })
    })

    it('keeps the producing input independently of configuration fallback and exports only allowed fields', () => {
        const state = {
            outputRenderingFormat: 'inherit' as const,
            status: 'failed' as const, text: 'partial', input: form, truncated: true,
            resolution: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'old', modelId: 'old-model', actionId: 'polish', warnings: [], effectivePreferences: { reasoning: { mode: 'provider-default' as const } } },
            error: { code: 'NETWORK_FAILED' as const, message: 'safe failure', retryable: true }, usage: { outputTokens: 3 }, historyId: 'h',
        }
        const saved = toWorkbenchSnapshot({ ...form, providerId: 'new', modelId: 'new-model' }, state)
        expect(saved).toEqual({ outputRenderingFormat: 'inherit' as const, ...form, result: 'partial', status: 'failed', resultTruncated: true })
        expect(saved).not.toHaveProperty('resolution')
        expect(saved).not.toHaveProperty('error')
        expect(saved).not.toHaveProperty('usage')
        const local = restorableResult(state)
        state.resolution.modelId = 'mutated'
        expect(local.resolution?.modelId).toBe('old-model')
    })

    it('restores history provenance and usage without synthesizing actual model parameters', () => {
        const item: HistoryItemV1 = { outputRenderingFormat: 'inherit', favorite: false, schemaVersion: 1, id: 'h', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, ...form, actionName: 'Polish', providerName: 'Old provider', result: 'old', resultTruncated: true, usage: { outputTokens: 3 }, surface: 'workbench' }
        const entry = fromHistoryItem(item)
        expect(entry.result).toMatchObject({ input: form, text: 'old', truncated: true, usage: { outputTokens: 3 }, historyId: 'h' })
        expect(entry.result.resolution).toBeUndefined()
    })
})
