import type { WorkbenchRequest, WorkbenchSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { createWorkbenchClient } from './workbench-client'

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
const snapshot: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'A', sourceLanguage: 'en', targetLanguage: 'ja', result: '', status: 'idle' }
const response = { version: 1, type: 'workbench.session', payload: { schemaVersion: 2 } }

describe('workbench client save and consume ordering', () => {
    it('copies nested offsets before a save waits behind another window draft', async () => {
        const gate = deferred<unknown>()
        const sent: WorkbenchRequest[] = []
        const client = createWorkbenchClient(async (request) => { sent.push(request); return sent.length === 1 ? gate.promise : response })
        const first = client.save(1, snapshot)
        const value = { ...snapshot, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8 } }
        const second = client.save(1, value)
        value.contextualLookup.start = 9
        value.contextualLookup.end = 12
        await Promise.resolve()
        expect(sent).toHaveLength(1)
        gate.resolve(response)
        await Promise.all([first, second])
        expect(sent[1]).toMatchObject({ payload: { contextualLookup: { start: 4, end: 8 } } })
    })
    it('captures drafts and sends saves serially even after an old failure', async () => {
        const first = deferred<unknown>()
        const sent: WorkbenchRequest[] = []
        const client = createWorkbenchClient(async (request) => { sent.push(request); return sent.length === 1 ? first.promise : response })
        const mutable = { ...snapshot }
        const a = client.save(1, mutable).catch((reason: unknown) => reason)
        mutable.text = 'mutated'
        const b = client.save(1, { ...snapshot, text: 'B' })
        await Promise.resolve()
        expect(sent).toHaveLength(1)
        expect(sent[0]).toMatchObject({ payload: { text: 'A' } })
        first.reject(new Error('old save failed'))
        await a
        await b
        expect(sent.map((request) => request.type)).toEqual(['workbench.session.save', 'workbench.session.save'])
        expect(sent[1]).toMatchObject({ payload: { text: 'B' } })
    })

    it('waits for already-issued saves before consuming the matching pending ID', async () => {
        const save = deferred<unknown>()
        const sent: WorkbenchRequest[] = []
        const client = createWorkbenchClient(async (request) => { sent.push(request); return request.type === 'workbench.session.save' ? save.promise : { ...response, consumed: false } })
        const saving = client.save(2, snapshot)
        const consuming = client.consume(2, 'exact-id')
        await Promise.resolve()
        expect(sent.map((request) => request.type)).toEqual(['workbench.session.save'])
        save.resolve(response)
        await saving
        expect((await consuming).consumed).toBe(false)
        expect(sent[1]).toEqual({ version: 1, type: 'workbench.handoff.consume', windowId: 2, id: 'exact-id' })
    })

    it('keeps windows independent and a later current save follows consumption', async () => {
        const first = deferred<unknown>()
        const sent: WorkbenchRequest[] = []
        const client = createWorkbenchClient(async (request) => { sent.push(request); return sent.length === 1 ? first.promise : response })
        const a = client.save(1, snapshot)
        await client.save(2, { ...snapshot, text: 'other window' })
        const consume = client.consume(1, 'pending')
        const current = client.save(1, { ...snapshot, text: 'received' })
        expect(sent).toHaveLength(2)
        first.resolve(response)
        await Promise.all([a, consume, current])
        expect(sent.map((request) => request.type)).toEqual(['workbench.session.save', 'workbench.session.save', 'workbench.handoff.consume', 'workbench.session.save'])
        expect(sent.at(-1)).toMatchObject({ windowId: 1, payload: { text: 'received' } })
    })
})


describe('queued output format capture', () => {
    it.each(['inherit', 'text', 'markdown'] as const)('freezes %s with the same text and range before a queued save', async format => {
        const gate = deferred<unknown>()
        const sent: WorkbenchRequest[] = []
        const client = createWorkbenchClient(async request => { sent.push(request); return sent.length === 1 ? gate.promise : response })
        const first = client.save(1, snapshot)
        const pending = { ...snapshot, text: 'The bank is open.', result: '**Captured**', status: 'cancelled' as const, resultTruncated: false, actionId: 'translate', contextualLookup: { start: 4, end: 8 }, outputRenderingFormat: format }
        const second = client.save(1, pending)
        pending.text = 'new source'
        pending.result = 'new body'
        pending.outputRenderingFormat = format === 'text' ? 'markdown' : 'text'
        pending.contextualLookup.end = 12
        await Promise.resolve()
        expect(sent).toHaveLength(1)
        gate.resolve(response)
        await Promise.all([first, second])
        expect(sent[1]).toMatchObject({ payload: { text: 'The bank is open.', result: '**Captured**', status: 'cancelled', resultTruncated: false, contextualLookup: { start: 4, end: 8 }, outputRenderingFormat: format } })
    })
})
