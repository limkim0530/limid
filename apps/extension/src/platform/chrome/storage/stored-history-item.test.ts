import { describe, expect, it } from 'vitest'
import { backupHistory } from '../../../test-utils/backup'
import { readStoredHistoryItem, toStoredHistoryItem } from './stored-history-item'

describe('current stored history rows', () => {
    it.each([true, false])('derives and validates the private projection of favorite=%s without leaking or mutating fields', (favorite) => {
        const item = backupHistory(1, { favorite, resultTruncated: true, usage: { outputTokens: 7 } })
        const raw = { ...item, favoriteKey: favorite ? 1 : 0, apiKey: 'private', metadata: 'fixture' }
        const before = structuredClone(raw)
        expect(toStoredHistoryItem(item)).toEqual({ ...item, favoriteKey: favorite ? 1 : 0 })
        expect(readStoredHistoryItem(raw)).toEqual(item)
        expect(raw).toEqual(before)
        expect(toStoredHistoryItem(raw)).toEqual({ ...item, favoriteKey: favorite ? 1 : 0 })
    })
    it.each([undefined, null, false, true, -1, 2, '0', '1'])('rejects a missing or invalid private index key %j', (favoriteKey) => {
        expect(() => readStoredHistoryItem({ ...backupHistory(1), favoriteKey })).toThrow()
    })
    it.each([true, false])('rejects a mismatched private index key for favorite=%s', (favorite) => {
        expect(() => readStoredHistoryItem({ ...backupHistory(1, { favorite }), favoriteKey: favorite ? 0 : 1 })).toThrow()
    })
    it.each([undefined, null, 0, 1, 'false'])('rejects an invalid public flag %j rather than normalizing it', (favorite) => {
        const raw = { ...backupHistory(1), favorite, favoriteKey: 0 }
        expect(() => readStoredHistoryItem(raw)).toThrow()
        expect(() => toStoredHistoryItem(raw as never)).toThrow()
    })
    it('rejects an actually missing flag and malformed identity or result fields', () => {
        const { favorite: _favorite, ...missing } = backupHistory(1)
        for (const raw of [{ ...missing, favoriteKey: 0 }, { ...backupHistory(1), text: '', favoriteKey: 0 }, { ...backupHistory(1), result: 7, favoriteKey: 0 }]) {
            expect(() => readStoredHistoryItem(raw)).toThrow()
        }
    })
    it.each([true, false, undefined])('preserves the current optional truncation fact %s and missing provider usage', (resultTruncated) => {
        const item = backupHistory(1, { resultTruncated })
        expect(readStoredHistoryItem(toStoredHistoryItem(item))).toEqual(item)
        expect(item.usage).toBeUndefined()
    })
})
