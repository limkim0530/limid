import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranslationStartMessageV1, WorkbenchRequest, WorkbenchSnapshot } from '@limid/contracts'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { useTranslation } from '../translation/use-translation'
import { fromWorkbenchSnapshot, toWorkbenchSnapshot } from './snapshot'
import { useWorkbenchSession } from './use-workbench-session'

const empty: WorkbenchSnapshot = { text: '', sourceLanguage: 'auto', targetLanguage: 'en', providerId: 'p', modelId: 'm', actionId: 'translate', result: '', outputRenderingFormat: 'text', status: 'idle' }
const details = { text: 'careful', sourceLanguage: 'auto', targetLanguage: 'fr', providerId: 'p', modelId: 'm', actionId: 'translate', wordLookup: 'details' as const }
let root: Root, container: HTMLDivElement, run: ReturnType<typeof useTranslation>, session: ReturnType<typeof useWorkbenchSession>
let inputs: TranslationStartMessageV1['payload'][], handlers: TranslationStreamHandlers[]
let requests: WorkbenchRequest[]
const changed = vi.fn()
beforeEach(async () => {
    vi.useFakeTimers(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); changed.mockClear(); inputs = []; handlers = []; requests = []
    const client = createWorkbenchClient(async request => { requests.push(request); return { version: 1, type: 'ok' } })
    const translation = { start: (input: TranslationStartMessageV1['payload'], callbacks: TranslationStreamHandlers) => { inputs.push(input); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() }
    container = document.createElement('div'); document.body.append(container); root = createRoot(container)
    function Harness() { run = useTranslation(translation); session = useWorkbenchSession({ client, run, initialForm: empty, keepCompletedResultOnEdit: true, onTaskChange: changed, onSaveFailure: vi.fn() }); return <span>{session.form.text}</span> }
    await act(async () => root.render(<Harness />)); await act(async () => session.initialize(1, fromWorkbenchSnapshot(empty))); changed.mockClear()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers() })
describe('Panel single details acceptance', () => {
    it('captures an unrun parent draft and its original raw/input, sends once, and returns without requests', async () => {
        const original = { text: 'parent source', sourceLanguage: 'en', targetLanguage: 'fr', providerId: 'p', modelId: 'm', actionId: 'polish' }
        await act(async () => session.edit(original)); await act(async () => session.start())
        await act(async () => handlers[0]!.onCompleted({ text: 'parent raw result', usage: { outputTokens: 4 } }))
        await act(async () => session.edit({ text: 'unrun parent' })); await act(async () => session.edit({ text: 'unrun parent draft' }))
        expect(session.hasUnrunDraft).toBe(true); expect(run.getState()).toMatchObject({ text: 'parent raw result', input: original, status: 'completed' })
        await act(async () => vi.advanceTimersByTimeAsync(500))
        const persisted = requests.filter(request => request.type === 'workbench.session.save').at(-1)!
        expect(persisted).toMatchObject({ payload: { text: 'unrun parent draft', result: '', status: 'idle' } }); expect(persisted).not.toHaveProperty('payload.unrunDraft')
        const expected = run.getState().input
        changed.mockClear()
        await act(async () => { expect(session.wordDetails(details, expected)).toBe(true); expect(session.wordDetails(details, expected)).toBe(false) })
        expect(inputs).toEqual([original, details]); expect(changed).toHaveBeenCalledOnce(); expect(session.canBack).toBe(true)
        await act(async () => handlers[1]!.onCompleted({ text: 'Word: careful' }))
        expect(toWorkbenchSnapshot(session.getForm(), run.getState())).toMatchObject({ wordLookup: 'details', text: 'careful' })
        await act(async () => session.navigate(-1))
        expect(session.getForm().text).toBe('unrun parent draft'); expect(run.getState()).toMatchObject({ text: 'parent raw result', input: original, usage: { outputTokens: 4 } }); expect(inputs).toHaveLength(2)
        await act(async () => session.navigate(1)); expect(session.getForm().wordLookup).toBe('details'); expect(inputs).toHaveLength(2)
    })
    it('keeps same-word ordinary and details separate and clears mode only on actual text/other Action edits', async () => {
        await act(async () => { session.edit({ text: 'careful' }); run.restore({ status: 'completed', text: 'ordinary word', outputRenderingFormat: 'text', input: { ...details, wordLookup: undefined } }) })
        await act(async () => session.wordDetails(details, run.getState().input)); await act(async () => handlers[0]!.onCompleted({ text: 'full word' }))
        await act(async () => session.edit({ text: 'careful', targetLanguage: 'ja', modelId: 'other' })); expect(session.getForm().wordLookup).toBe('details')
        await act(async () => session.edit({ text: 'careful reader' })); expect(session.getForm().wordLookup).toBeUndefined()
        await act(async () => { session.navigate(-1); session.edit({ actionId: 'polish' }) }); expect(session.getForm().wordLookup).toBeUndefined()
    })
})
