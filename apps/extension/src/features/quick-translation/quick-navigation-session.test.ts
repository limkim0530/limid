import type { TranslationStartMessageV1 } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { TranslationViewState } from '../translation/use-translation'
import { copyQuickResult } from './quick-navigation'
import { createQuickNavigationSession, type QuickTaskBinding } from './quick-navigation-session'

const content = (text: string) => ({ selection: { text, capturedAt: 1, rect: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 } } })
const input = (text: string): TranslationStartMessageV1['payload'] => ({ text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p', modelId: 'm', actionId: 'translate' })
function live(text: string) {
    let state: TranslationViewState = { status: 'completed', text: 'result ' + text, outputRenderingFormat: 'text', input: input(text) }
    let mutation = false
    const binding: QuickTaskBinding = { capture: vi.fn(() => ({ result: copyQuickResult(state) })), retire: vi.fn(), suspendTransient: () => undefined, canNavigate: () => !mutation }
    return { binding, setResult: (next: TranslationViewState) => { state = next }, mutation: (busy: boolean) => { mutation = busy } }
}

describe('Quick card synchronous owner', () => {
    it('suspends only transient intent without capture, retirement, revocation, activation or publication', () => {
        const publish = vi.fn(), revoke = vi.fn(), session = createQuickNavigationSession({ ...content('A'), writeback: { available: () => true, subscribe: () => () => undefined, replace: vi.fn(), revoke } }, publish)
        const liveA = live('A'), suspend = vi.fn(); liveA.binding.suspendTransient = suspend
        const task = session.getActivation(); task.register(liveA.binding); publish.mockClear()
        const state = session.getState(), capability = session.getWriteback()
        session.suspendTransient(); session.suspendTransient()
        expect(suspend).toHaveBeenCalledTimes(2); expect(liveA.binding.capture).not.toHaveBeenCalled(); expect(liveA.binding.retire).not.toHaveBeenCalled(); expect(revoke).not.toHaveBeenCalled()
        expect(session.getActivation()).toBe(task); expect(task.current()).toBe(true); expect(session.getState()).toBe(state); expect(session.getWriteback()).toBe(capability); expect(publish).not.toHaveBeenCalled()
        session.close(); session.suspendTransient(); expect(suspend).toHaveBeenCalledTimes(2); expect(liveA.binding.retire).toHaveBeenCalledOnce(); expect(revoke).toHaveBeenCalledOnce()
    })
    it('captures a delta before render and retires the old binding before publishing the next activation', () => {
        const order: string[] = []
        const session = createQuickNavigationSession(content('A'), kind => order.push(kind))
        const a = live('A')
        a.binding.retire = () => { order.push('retire'); expect(session.getActivation().current()).toBe(true) }
        session.getActivation().register(a.binding)
        a.setResult({ status: 'streaming', text: 'latest unrendered delta', outputRenderingFormat: 'markdown', input: input('A') })
        session.openSource(content('B'))
        expect(order.slice(-2)).toEqual(['retire', 'source'])
        expect(session.getState().entries[0]!.result).toMatchObject({ status: 'cancelled', text: 'latest unrendered delta', outputRenderingFormat: 'markdown' })
    })

    it('never revives A’s old activation when returning B → A and ignores an old unregister', () => {
        const session = createQuickNavigationSession(content('A'), () => undefined)
        const oldA = session.getActivation()
        const a = live('A')
        const unregisterA = oldA.register(a.binding)
        session.openSource(content('B'))
        const b = live('B')
        session.getActivation().register(b.binding)
        expect(session.navigate(-1)).toBe(true)
        const restoredA = session.getActivation()
        const currentA = live('A')
        restoredA.register(currentA.binding)
        unregisterA()
        expect(restoredA.entry.id).toBe(oldA.entry.id)
        expect(restoredA.token).not.toBe(oldA.token)
        expect(oldA.current()).toBe(false)
        expect(restoredA.current()).toBe(true)
        expect(oldA.beginAttempt({})).toBe(false)
        expect(oldA.chooseAction('polish')).toBe(false)
        expect(oldA.chooseTarget('ja', { first: 'zh-Hans', second: 'en' })).toBe(false)
        expect(session.navigate(1)).toBe(true)
        expect(currentA.binding.retire).toHaveBeenCalledOnce()
    })

    it('keeps a newer registration when an older layout cleanup fires on the same activation', () => {
        const session = createQuickNavigationSession(content('A'), () => undefined)
        const first = live('A'), next = live('A')
        const detach = session.getActivation().register(first.binding)
        session.getActivation().register(next.binding)
        detach()
        session.openSource(content('B'))
        expect(next.binding.capture).toHaveBeenCalledOnce()
        expect(next.binding.retire).toHaveBeenCalledOnce()
        expect(first.binding.retire).not.toHaveBeenCalled()
    })

    it('accepts only the latest attempt once and branches without replacing its Root activation', () => {
        const changes = vi.fn()
        const session = createQuickNavigationSession(content('A'), changes)
        session.getActivation().register(live('A').binding)
        session.openSource(content('B'))
        session.getActivation().register(live('B').binding)
        session.navigate(-1)
        const task = session.getActivation()
        task.register(live('A').binding)
        const older = {}, latest = {}
        task.beginAttempt(older)
        task.beginAttempt(latest)
        expect(task.acceptInput({ ...input('A'), modelId: 'changed' }, older)).toBe(false)
        expect(task.acceptInput({ ...input('A'), modelId: 'changed' }, latest)).toBe(true)
        expect(task.acceptInput({ ...input('A'), modelId: 'changed' }, latest)).toBe(false)
        expect(session.getActivation()).toBe(task)
        expect(session.getState().entries.map(entry => entry.id)).toEqual([0, 2])
        expect(changes.mock.calls.filter(([change]) => change === 'run')).toHaveLength(1)
    })

    it('preserves forward on an identical Retry and refuses an attempt after navigation', () => {
        const session = createQuickNavigationSession(content('A'), () => undefined)
        session.getActivation().register(live('A').binding)
        session.openSource(content('B'))
        session.getActivation().register(live('B').binding)
        session.navigate(-1)
        const task = session.getActivation(), attempt = {}
        task.register(live('A').binding)
        task.beginAttempt(attempt)
        expect(task.acceptInput(input('A'), attempt)).toBe(true)
        expect(session.canNavigate(1)).toBe(true)
        session.navigate(1)
        expect(task.acceptInput(input('A'), {})).toBe(false)
    })

    it('keeps the card caret writer across Action and navigation until another source replaces it', () => {
        const writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() }
        const session = createQuickNavigationSession({ ...content('A'), control: true, writeback }, () => undefined)
        session.getActivation().register(live('A').binding)
        expect(session.getActivation().chooseAction('polish')).toBe(true)
        expect(session.getWriteback()).toBe(writeback)
        expect(writeback.revoke).not.toHaveBeenCalled()
        session.getActivation().register(live('A').binding)
        session.navigate(-1)
        expect(writeback.revoke).not.toHaveBeenCalled()
        expect(session.isControlContent()).toBe(true)
        expect(session.getWriteback()).toBe(writeback)
        session.getActivation().register(live('A').binding)
        session.getActivation().chooseAction('polish')
        expect(session.getWriteback()).toBe(writeback)
        const newCapability = { available: () => true, subscribe: () => () => undefined, replace: writeback.replace, revoke: vi.fn() }
        session.openSource({ ...content('A'), control: true, writeback: newCapability })
        expect(writeback.revoke).toHaveBeenCalledOnce()
        expect(session.getWriteback()).toBe(newCapability)
    })

    it('blocks both local directions during a submitted mutation while a Kernel source can still replace it', () => {
        const session = createQuickNavigationSession(content('A'), () => undefined)
        session.getActivation().register(live('A').binding)
        session.openSource(content('B'))
        const b = live('B')
        session.getActivation().register(b.binding)
        b.mutation(true)
        expect(session.canNavigate(-1)).toBe(false)
        expect(session.navigate(-1)).toBe(false)
        expect(b.binding.retire).not.toHaveBeenCalled()
        expect(session.getActivation().chooseAction('polish')).toBe(false)
        expect(session.getActivation().chooseTarget('ja', { first: 'zh-Hans', second: 'en' })).toBe(false)
        expect(session.openSource(content('C'))).toBe(true)
        expect(b.binding.retire).toHaveBeenCalledOnce()
    })

    it('retains a safe snapshot after content cleanup and allows the stable shell to navigate without a binding', () => {
        const session = createQuickNavigationSession(content('A'), () => undefined)
        session.getActivation().register(live('A').binding)
        session.openSource(content('B'))
        const b = live('B')
        const detach = session.getActivation().register(b.binding)
        detach()
        expect(session.getState().entries[1]!.result.text).toBe('result B')
        expect(session.navigate(-1)).toBe(true)
        expect(session.navigate(1)).toBe(true)
        expect(session.getActivation().entry.result.text).toBe('result B')
    })

    it('marks only a text-control source as control content, although every source may carry a caret writer', () => {
        const writer = () => ({ available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() })
        const session = createQuickNavigationSession({ ...content('page text'), writeback: writer() }, () => undefined)
        expect(session.getWriteback()).toBeDefined()
        expect(session.isControlContent()).toBe(false)
        session.openSource({ ...content('field text'), control: true, writeback: writer() })
        expect(session.isControlContent()).toBe(true)
        session.openSource({ ...content('more page text'), writeback: writer() })
        expect(session.isControlContent()).toBe(false)
    })

    it('closes once, retires the source and discards all memory without leaving a reusable capability', () => {
        const writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() }
        const session = createQuickNavigationSession({ ...content('A'), writeback }, () => undefined)
        const a = live('A'), task = session.getActivation()
        const detach = task.register(a.binding)
        session.close(); session.close(); detach()
        expect(a.binding.retire).toHaveBeenCalledOnce()
        expect(writeback.revoke).toHaveBeenCalledOnce()
        expect(session.getState().entries).toEqual([])
        expect(session.isControlContent()).toBe(false)
        expect(session.getWriteback()).toBeUndefined()
        expect(session.openSource(content('B'))).toBe(false)
        expect(task.current()).toBe(false)
    })
})


describe('pinned context retirement', () => {
    it('captures the latest result, retires every operation and restores without replaying or reviving an old capability', () => {
        const revoke = vi.fn()
        const session = createQuickNavigationSession({ ...content('A'), writeback: { available: () => true, subscribe: () => () => undefined, revoke, replace: async () => ({ ok: true }) } }, () => undefined)
        const task = session.getActivation(), a = live('A')
        const unregister = task.register(a.binding)
        a.setResult({ status: 'streaming', text: 'latest streamed result', outputRenderingFormat: 'text', input: input('A') })
        session.setContextEnabled(false)
        expect(a.binding.retire).toHaveBeenCalledOnce()
        expect(revoke).toHaveBeenCalledOnce()
        expect(task.current()).toBe(false)
        expect(session.getActivation().current()).toBe(false)
        expect(session.getWriteback()).toBeUndefined()
        expect(session.openSource(content('B'))).toBe(false)
        session.setContextEnabled(true)
        const restored = session.getActivation()
        expect(restored.current()).toBe(true)
        expect(restored.mode).toBe('restore')
        expect(restored.entry.result).toMatchObject({ status: 'cancelled', text: 'latest streamed result', input: input('A') })
        restored.register(live('A').binding)
        unregister()
        expect(task.beginAttempt({})).toBe(false)
        expect(session.getWriteback()).toBeUndefined()
        expect(session.getState().entries).toHaveLength(1)
    })
})
