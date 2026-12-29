import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingsProjectionV1, TranslationStartMessageV1 } from '@limid/contracts'
import { LocaleProvider } from '../../i18n/react'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { ControlledSettingsPort } from '../../test-utils/settings-port'
import { deferred, recordingSpeech } from '../../test-utils/speech'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'
import { QuickCardShell } from './QuickCardShell'
import { createQuickNavigationSession } from './quick-navigation-session'
import { createQuickPageActivity } from './quick-page-activity'

const projection: SettingsProjectionV1 = { version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p', defaultModelId: 'm', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }, speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
let root: Root, element: HTMLDivElement, props: QuickTranslationRootProps
let reads: ReturnType<typeof deferred<unknown>>[], handlers: TranslationStreamHandlers[], inputs: TranslationStartMessageV1['payload'][]
let speech: ReturnType<typeof recordingSpeech>
let activity: ReturnType<typeof createQuickPageActivity>, session: ReturnType<typeof createQuickNavigationSession>
const cancel = vi.fn(), dispose = vi.fn(), writes = vi.fn(), mover = { start: vi.fn(), move: vi.fn(), end: vi.fn(), nudge: vi.fn() }
const envelope = (payload = projection) => ({ version: 1, type: 'settings.projection', payload })
beforeEach(() => {
    vi.clearAllMocks(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    reads = []; handlers = []; inputs = []; speech = recordingSpeech()
    vi.stubGlobal('chrome', { runtime: { connect: () => new ControlledSettingsPort().asPort() } })
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    activity = createQuickPageActivity(true)
    const selection = { text: 'Original task.', capturedAt: 1, rect: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 } }
    session = createQuickNavigationSession({ selection }, () => undefined)
    props = { selection, task: session.getActivation(), activity,
        runtime: createRuntimeRequestClient(async request => {
            if (request.type === 'settings.projection.get') { const value = deferred<unknown>(); reads.push(value); return value.promise }
            return { version: 1, type: 'ok' }
        }),
        translation: { start: (payload, callbacks) => { inputs.push(payload); handlers.push(callbacks); return { requestId: String(inputs.length), cancel } }, dispose },
        speech: speech.synthesizer, vocabulary: { lookup: async () => undefined, collect: writes, forget: writes }, workbench: createWorkbenchClient(async request => { writes(request); throw new Error('Unexpected handoff') }), onClose: vi.fn(),
    }
})
afterEach(async () => { await act(async () => { session.close(); root.unmount() }); activity.close(); element.remove(); vi.unstubAllGlobals() })
const render = async () => { await act(async () => root.render(<LocaleProvider locale="en"><QuickCardShell layout={props.layout ?? 'standard'} pinned={false} onTogglePin={vi.fn()} onExpand={vi.fn()} onClose={props.onClose} mover={mover}><QuickTranslationRoot {...props} /></QuickCardShell></LocaleProvider>)) }
const setActive = async (next: boolean) => { await act(async () => { activity.setActive(next); if (!next) session.suspendTransient() }) }
const click = async (text: string) => { const button = [...element.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.trim() === text || value.getAttribute('aria-label') === text); if (!button) throw new Error('Button missing: ' + text); await act(async () => button.click()) }
const ready = async () => { await render(); await act(async () => reads[0]!.resolve(envelope())) }

describe('card activity is separate from its actual task and translation owner', () => {
    it.each(['standard', 'compact'] as const)('%s retains an explicit stream and same DOM while inactive; return never sends or writes', async layout => {
        props.layout = layout; await ready()
        const task = session.getActivation(), before = session.getState(), card = element.querySelector('.ai-card'), result = element.querySelector('.ai-card__result')
        await act(async () => { handlers[0]!.onStarted?.(); handlers[0]!.onDelta('first ') })
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('first ')
        await setActive(false); await setActive(false)
        expect(activity.getSnapshot()).toEqual({ active: false, epoch: 1 })
        expect(session.getActivation()).toBe(task); expect(task.current()).toBe(true); expect(session.getState()).toBe(before)
        expect(cancel).not.toHaveBeenCalled(); expect(dispose).not.toHaveBeenCalled()
        await act(async () => handlers[0]!.onDelta('last'))
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('first last')
        await act(async () => handlers[0]!.onCompleted({ text: 'first last' }))
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('first last')
        await setActive(true)
        expect(element.querySelector('.ai-card')).toBe(card); expect(element.querySelector('.ai-card__result')).toBe(result)
        expect(inputs).toHaveLength(1); expect(reads).toHaveLength(1); expect(writes).not.toHaveBeenCalled(); expect(speech.requests).toHaveLength(0)
    })
    it('cancels the unsent preparation and lets explicit Retry run; the old finally cannot clear the new busy state', async () => {
        await render(); await setActive(false); await setActive(true)
        expect(element.textContent).toContain('Request was not sent.')
        expect(inputs).toHaveLength(0)
        await click('Retry')
        expect(reads).toHaveLength(2)
        await act(async () => reads[0]!.resolve(envelope()))
        expect(inputs).toHaveLength(0); expect(element.querySelector('.ai-btn.danger')).not.toBeNull()
        await act(async () => reads[1]!.resolve(envelope()))
        expect(inputs).toHaveLength(1); expect(element.textContent).not.toContain('Request was not sent.')
    })
    it('stops the current speech operation, keeps the result and never automatically resumes sound', async () => {
        await ready(); await act(async () => handlers[0]!.onCompleted({ text: 'Complete result.' }))
        await click('Listen'); expect(speech.requests).toHaveLength(1)
        await setActive(false)
        expect(speech.requests[0]!.signal.aborted).toBe(true)
        await act(async () => speech.requests[0]!.pending.resolve()); await setActive(true)
        expect(speech.requests).toHaveLength(1); expect(element.querySelector('.ai-card__text')?.textContent).toBe('Complete result.')
        await click('Listen'); expect(speech.requests).toHaveLength(2); expect(inputs).toHaveLength(1)
    })
})
