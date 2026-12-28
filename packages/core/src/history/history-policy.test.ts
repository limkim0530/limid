import { describe, expect, it } from 'vitest'
import { historyRetentionBudget, mergeHistoryDecision } from './history-policy'

describe('history retention', () => {
    it.each([
        [1000, 0, 1000, 1000],
        [1000, 999, 1, 1000],
        [1000, 1000, 0, 1000],
        [1000, 1001, 0, 1001],
        [100, 5000, 0, 5000],
        [5000, 5000, 0, 5000],
    ])('target %s with %s stars leaves %s ordinary slots', (target, stars, ordinaryBudget, effectiveTarget) => {
        expect(historyRetentionBudget(target, stars)).toEqual({ ordinaryBudget, effectiveTarget })
    })
})

describe('history import decisions', () => {
    it.each([true, false])('a newer unstarred result preserves local star %s', (favorite) => {
        expect(mergeHistoryDecision({ updatedAt: 10, favorite }, { updatedAt: 11, favorite: false })).toEqual({ source: 'incoming', favorite, changed: true })
    })
    it.each([9, 10])('an older or equal-time star (%s) only promotes the local marker', (updatedAt) => {
        expect(mergeHistoryDecision({ updatedAt: 10, favorite: false }, { updatedAt, favorite: true })).toEqual({ source: 'local', favorite: true, changed: true })
        expect(mergeHistoryDecision({ updatedAt: 10, favorite: true }, { updatedAt, favorite: true })).toEqual({ source: 'local', favorite: true, changed: false })
    })
    it('an unstarred import never cancels a local star', () => {
        const favorite = false
        expect(mergeHistoryDecision({ updatedAt: 10, favorite: true }, { updatedAt: 10, favorite })).toEqual({ source: 'local', favorite: true, changed: false })
    })
    it('takes a newer starred result and ignores an older unstarred result', () => {
        expect(mergeHistoryDecision({ updatedAt: 10, favorite: false }, { updatedAt: 11, favorite: true })).toEqual({ source: 'incoming', favorite: true, changed: true })
        expect(mergeHistoryDecision({ updatedAt: 10, favorite: false }, { updatedAt: 9, favorite: false })).toEqual({ source: 'local', favorite: false, changed: false })
    })
})
