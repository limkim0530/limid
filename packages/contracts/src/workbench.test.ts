import { describe, expect, it } from 'vitest'
import { workbenchRequestSchema, workbenchSessionSchema, workbenchSnapshotSchema } from './workbench'

const snapshot = { outputRenderingFormat: 'inherit' as const, text: 'Original', sourceLanguage: 'auto', targetLanguage: 'ja', result: 'result', status: 'completed' }

describe('workbench additive truncation contract', () => {
    it.each([true, false, undefined])('preserves %s through save, handoff and session schemas', (resultTruncated) => {
        const value = { ...snapshot, ...(resultTruncated === undefined ? {} : { resultTruncated }) }
        expect(workbenchSnapshotSchema.parse(value).resultTruncated).toBe(resultTruncated)
        expect(workbenchRequestSchema.parse({ version: 1, type: 'workbench.session.save', windowId: 1, payload: value })).toMatchObject({ payload: value })
        expect(workbenchRequestSchema.parse({ version: 1, type: 'workbench.handoff', payload: value })).toMatchObject({ payload: value })
        const session = workbenchSessionSchema.parse({ schemaVersion: 2, draft: value, pending: { id: 'p', createdAt: 1, snapshot: value } })
        expect(session.draft?.resultTruncated).toBe(resultTruncated)
        expect(session.pending?.snapshot.resultTruncated).toBe(resultTruncated)
    })

    it('rejects invalid truncation fields and strips local cache metadata', () => {
        expect(workbenchSnapshotSchema.safeParse({ ...snapshot, resultTruncated: 'true' }).success).toBe(false)
        const parsed = workbenchSnapshotSchema.parse({ ...snapshot, error: 'private', resolution: {}, entries: [], apiKey: 'key' })
        expect(parsed).toEqual(snapshot)
    })
})
