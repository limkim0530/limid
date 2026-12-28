import { describe, expect, it } from 'vitest'
import type { SelectionSnapshot } from '../selection/selection-snapshot'
import { quickTranslationReducer, type QuickTranslationState } from './quick-translation-machine'

const selection: SelectionSnapshot = { text: 'hi', rect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }, capturedAt: 0 }
const idle: QuickTranslationState = { status: 'idle', selection }
const error = { code: 'AUTH_INVALID' as const, message: 'x', retryable: false }

describe('quickTranslationReducer', () => {
    it('idle -> connecting -> streaming -> completed', () => {
        let s = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        expect(s.status).toBe('connecting')
        s = quickTranslationReducer(s, { type: 'started', requestId: 'r1' })
        expect(s).toMatchObject({ status: 'streaming', text: '' })
        s = quickTranslationReducer(s, { type: 'delta', requestId: 'r1', text: '你' })
        s = quickTranslationReducer(s, { type: 'delta', requestId: 'r1', text: '好' })
        expect(s).toMatchObject({ status: 'streaming', text: '你好' })
        s = quickTranslationReducer(s, { type: 'completed', requestId: 'r1', text: '你好' })
        expect(s).toMatchObject({ status: 'completed', text: '你好' })
    })

    it('drops events for a different requestId', () => {
        const connecting = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        expect(quickTranslationReducer(connecting, { type: 'delta', requestId: 'old', text: 'stale' })).toBe(connecting)
        expect(quickTranslationReducer(connecting, { type: 'completed', requestId: 'old', text: 'stale' })).toBe(connecting)
    })

    it('delta before started still moves to streaming', () => {
        const connecting = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        expect(quickTranslationReducer(connecting, { type: 'delta', requestId: 'r1', text: 'a' })).toMatchObject({ status: 'streaming', text: 'a' })
    })

    it('failed keeps partial text; cancelled keeps partial text', () => {
        let s = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        s = quickTranslationReducer(s, { type: 'delta', requestId: 'r1', text: 'part' })
        const failed = quickTranslationReducer(s, { type: 'failed', requestId: 'r1', error })
        expect(failed).toMatchObject({ status: 'failed', text: 'part', error })
        const cancelled = quickTranslationReducer(s, { type: 'cancelled', requestId: 'r1' })
        expect(cancelled).toMatchObject({ status: 'cancelled', text: 'part' })
    })

    it('terminal states ignore late stream events', () => {
        let s = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        s = quickTranslationReducer(s, { type: 'completed', requestId: 'r1', text: 'done' })
        expect(quickTranslationReducer(s, { type: 'delta', requestId: 'r1', text: 'late' })).toBe(s)
        expect(quickTranslationReducer(s, { type: 'failed', requestId: 'r1', error })).toBe(s)
    })

    it('retry from failed/completed/cancelled creates a new request; start while busy is ignored', () => {
        let s = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        expect(quickTranslationReducer(s, { type: 'start', requestId: 'r2' })).toBe(s)
        s = quickTranslationReducer(s, { type: 'failed', requestId: 'r1', error })
        s = quickTranslationReducer(s, { type: 'start', requestId: 'r2' })
        expect(s).toMatchObject({ status: 'connecting', requestId: 'r2' })
        // old stream events no longer apply
        expect(quickTranslationReducer(s, { type: 'delta', requestId: 'r1', text: 'old' })).toBe(s)
    })

    it('reset returns to idle keeping the selection', () => {
        const s = quickTranslationReducer(idle, { type: 'start', requestId: 'r1' })
        expect(quickTranslationReducer(s, { type: 'reset' })).toEqual(idle)
    })
})
