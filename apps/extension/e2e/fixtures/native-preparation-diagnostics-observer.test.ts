import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installPreparationObserver } from './native-preparation-diagnostics-observer'
import type { PreparationObserver } from './native-preparation-diagnostics-types'

const observers: PreparationObserver[] = []
beforeEach(() => {
    document.body.innerHTML = '<textarea id="ta">private fixture value</textarea><p id="text">private selected text</p>'
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
})
afterEach(() => { for (const observer of observers.splice(0)) observer.dispose(observer.token); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function install(): PreparationObserver { const observer = installPreparationObserver({ token: 'original-token', label: 'root', selector: '#ta' }); observers.push(observer); return observer }

describe('original Document preparation observer', () => {
    it('reads the original control and weak node identities without changing focus, selection, text or DOM', () => {
        const field = document.querySelector<HTMLTextAreaElement>('#ta')!
        field.setSelectionRange(7, 18)
        const before = document.body.innerHTML, focus = vi.spyOn(field, 'focus'), click = vi.spyOn(field, 'click'), range = vi.spyOn(field, 'setSelectionRange')
        const observer = install(), result = observer.finish(observer.token)
        expect(result.initial.control).toMatchObject({ start: 7, end: 18, connected: true })
        expect(result.final?.control?.node.id).toBe(result.initial.control?.node.id)
        expect(result.final?.activeElement.id).toBe(result.initial.activeElement.id)
        expect(focus).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled(); expect(range).not.toHaveBeenCalled()
        expect(document.body.innerHTML).toBe(before)
        expect(JSON.stringify(result)).not.toContain('private fixture value'); expect(JSON.stringify(result)).not.toContain('private selected text')
    })
    it('keeps event.timeStamp separate from callback time and counts ring eviction without logging keys', () => {
        const observer = install(), field = document.querySelector('#ta')!
        vi.spyOn(performance, 'now').mockReturnValue(912.5)
        for (let index = 0; index < 180; index++) {
            const event = new KeyboardEvent('keydown', { key: 'secret-key-text', ctrlKey: true, shiftKey: true, bubbles: true })
            Object.defineProperty(event, 'timeStamp', { value: 17.25 }); field.dispatchEvent(event)
        }
        const result = observer.finish(observer.token), timeline = result.timeline
        expect(timeline.events).toHaveLength(128); expect(timeline.dropped).toBe(53)
        expect(timeline.firstSeq).toBe(54); expect(timeline.lastSeq).toBe(181)
        expect(timeline.events[0]).toMatchObject({ now: 912.5, eventTimeStamp: 17.25, type: 'keydown', modifiers: { ctrl: true, shift: true } })
        expect(JSON.stringify(result)).not.toContain('secret-key-text')
        expect(result.clock).toMatchObject({ source: 'document-performance', eventTimeStampSource: 'event-timeStamp' })
    })
    it('refuses a same-realm document.open replacement and never samples its new control', () => {
        const originalDocument = document, observer = install(), first = observer.initial
        document.open()
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- Test the required same-realm document.open replacement.
        document.write('<!doctype html><html><body><textarea id="ta">replacement-secret</textarea></body></html>'); document.close()
        expect(document).toBe(originalDocument)
        expect(observer.ownsDocument(observer.token)).toBe(false)
        const result = observer.finish(observer.token)
        expect(result.status).toBe('replaced'); expect(result.final).toBeNull(); expect(result.initial).toEqual(first.initial)
        expect(JSON.stringify(result)).not.toContain('replacement-secret')
    })
    it('retains the original field when a new node reuses its fixture id', () => {
        const observer = install(), oldId = observer.initial.initial.control?.node.id
        document.querySelector('#ta')!.remove(); const replacement = document.createElement('textarea'); replacement.id = 'ta'; replacement.value = 'replacement-secret'; document.body.append(replacement)
        const result = observer.finish(observer.token)
        expect(result.status).toBe('collected'); expect(result.final?.control).toMatchObject({ connected: false, node: { id: oldId } })
        expect(JSON.stringify(result)).not.toContain('replacement-secret')
    })
    it('binds card and body nodes, captures public UI transitions, and marks private identities unavailable', async () => {
        const observer = install(), host = document.createElement('limid-quick-ui'), shadow = host.attachShadow({ mode: 'open' })
        shadow.innerHTML = '<section class="ai-card" data-status="completed"><div class="ai-card__body"><div class="ai-card__reading">private result</div></div><button class="ai-card__picker" data-value="translate">Translate</button><button aria-label="Back" disabled></button><button aria-label="Forward" disabled></button></section>'
        document.body.append(host); await Promise.resolve(); await Promise.resolve()
        const card = shadow.querySelector('.ai-card')!, button = shadow.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!, action = shadow.querySelector<HTMLButtonElement>('.ai-card__picker')!
        shadow.querySelector('.ai-card__reading')!.scrollTop = 24
        card.setAttribute('data-status', 'streaming'); button.disabled = false; action.dataset.value = 'polish'; action.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
        await Promise.resolve(); await Promise.resolve()
        const result = observer.finish(observer.token)
        expect(result.final?.ui).toMatchObject({ status: 'streaming', action: 'polish', backDisabled: false, bodyScrollTop: 24, taskIdentity: { status: 'unavailable' }, stackIdentity: { status: 'unavailable' } })
        expect(result.timeline.events.some(event => event.ui?.status === 'completed' && event.ui.backDisabled === true)).toBe(true)
        expect(result.timeline.events.some(event => event.ui?.status === 'streaming' && event.ui.backDisabled === false)).toBe(true)
        expect(JSON.stringify(result)).not.toContain('private result')
    })
    it('rejects foreign tokens and releases passive listeners exactly once, rejecting late events', () => {
        const remove = vi.spyOn(window, 'removeEventListener'), observer = install()
        expect(() => observer.finish('other-token')).toThrow('token mismatch')
        expect(() => observer.dispose('other-token')).toThrow('token mismatch')
        const report = observer.finish(observer.token), count = report.timeline.events.length
        observer.dispose(observer.token); window.dispatchEvent(new Event('blur'))
        expect(observer.finish(observer.token).timeline.events).toHaveLength(count)
        expect(remove.mock.calls.filter(call => call[0] === 'blur')).toHaveLength(1)
        expect(observer.ownsDocument(observer.token)).toBe(true)
    })
    it('retires on pagehide and does not reacquire the Document on a later focus event', () => {
        const observer = install()
        window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('focus'))
        const result = observer.finish(observer.token)
        expect(result.status).toBe('replaced'); expect(result.reason).toBe('original-pagehide'); expect(result.final).toBeNull()
        expect(result.timeline.events.some(event => event.type === 'pagehide')).toBe(true); expect(result.timeline.events.some(event => event.type === 'focus')).toBe(false)
    })
})
