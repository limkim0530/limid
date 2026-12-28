import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAutoLookupController } from './auto-lookup-controller'
import type { LookupTicket } from './contextual-lookup-ui-api'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
function setup() {
    const waiting = vi.fn(), controller = createAutoLookupController(waiting), submit = vi.fn(() => true)
    let current = true
    const ticket = (key = '1:5'): LookupTicket => ({ key, current: () => current, submit })
    return { controller, waiting, submit, ticket, invalidate: () => { current = false } }
}
describe('bounded automatic lookup intent', () => {
    it('is off initially; enabling and updates do not request an existing selection', () => {
        const s = setup()
        expect(s.controller.arm(s.ticket())).toBe(false)
        s.controller.setEnabled(true); s.controller.revalidate(); vi.runAllTimers()
        expect(s.submit).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('uses one fixed 500ms deadline for duplicates, then consumes before a reentrant submission', () => {
        const s = setup(); s.controller.setEnabled(true)
        s.submit.mockImplementation(() => { expect(s.controller.arm(s.ticket())).toBe(false); return true })
        expect(s.controller.arm(s.ticket())).toBe(true)
        vi.advanceTimersByTime(400); s.controller.arm(s.ticket())
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(99); expect(s.submit).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1); expect(s.submit).toHaveBeenCalledOnce()
        expect(s.waiting.mock.calls).toEqual([[true], [false]])
        expect(vi.getTimerCount()).toBe(0)
    })
    it('replaces a different pending range and only submits its own captured callback', () => {
        const s = setup(), other = vi.fn(() => true); s.controller.setEnabled(true)
        s.controller.arm(s.ticket()); vi.advanceTimersByTime(300)
        s.controller.arm({ ...s.ticket('9:13'), submit: other })
        vi.advanceTimersByTime(499); expect(s.submit).not.toHaveBeenCalled(); expect(other).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1); expect(other).toHaveBeenCalledOnce(); expect(s.submit).not.toHaveBeenCalled()
    })
    it.each(['cancel', 'disable', 'retire', 'owner', 'configuration'] as const)('cancels %s without replay when ready again', reason => {
        const s = setup(); s.controller.setEnabled(true); s.controller.arm(s.ticket())
        if (reason === 'cancel') s.controller.cancel()
        else if (reason === 'disable') s.controller.setEnabled(false)
        else if (reason === 'retire') s.controller.retire()
        else { s.invalidate(); s.controller.revalidate() }
        s.controller.setEnabled(true); vi.runAllTimers(); s.controller.revalidate()
        expect(s.submit).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('rechecks a changed owner at the deadline even without an update', () => {
        const s = setup(); s.controller.setEnabled(true); s.controller.arm(s.ticket()); s.invalidate()
        vi.advanceTimersByTime(500); expect(s.submit).not.toHaveBeenCalled()
    })
    it('never automatically retries a consumed synchronous rejection or mode restoration', () => {
        const s = setup(); s.submit.mockReturnValue(false); s.controller.setEnabled(true); s.controller.arm(s.ticket()); vi.advanceTimersByTime(500)
        s.controller.setEnabled(false); s.controller.setEnabled(true)
        expect(s.controller.arm(s.ticket())).toBe(false); vi.runAllTimers(); expect(s.submit).toHaveBeenCalledOnce()
        expect(s.controller.arm(s.ticket('9:13'))).toBe(true); vi.advanceTimersByTime(500); expect(s.submit).toHaveBeenCalledTimes(2)
    })
    it('cannot revive a retired owner and isolates a late callback from a fresh controller', () => {
        const s = setup(); s.controller.setEnabled(true); s.controller.arm(s.ticket()); s.controller.retire(); s.controller.retire()
        const fresh = setup(); fresh.controller.setEnabled(true); fresh.controller.arm(fresh.ticket())
        s.controller.setEnabled(true); expect(s.controller.arm(s.ticket())).toBe(false)
        vi.runAllTimers(); expect(s.submit).not.toHaveBeenCalled(); expect(fresh.submit).toHaveBeenCalledOnce()
    })
})
