import type { WorkbenchRequest, WorkbenchResponse, WorkbenchSnapshot } from '@limid/contracts'
import { invalidResponse, RequestError } from './request-error'

export function createWorkbenchClient(send: (request: WorkbenchRequest) => Promise<unknown>) {
    const queues = new Map<number, Promise<unknown>>()
    // A consume waits for issued saves; a failed save does not strand the next draft.
    const queued = <T>(windowId: number, operation: () => Promise<T>): Promise<T> => {
        const result = (queues.get(windowId) ?? Promise.resolve()).then(operation, operation)
        queues.set(windowId, result)
        const settled = (): void => { if (queues.get(windowId) === result) queues.delete(windowId) }
        void result.then(settled, settled)
        return result
    }
    const call = async (request: WorkbenchRequest): Promise<WorkbenchResponse> => {
        const raw = await send(request)
        if (typeof raw !== 'object' || raw === null || !('version' in raw) || raw.version !== 1 || !('type' in raw)) {
            throw invalidResponse('The workspace service is unavailable. Please try again.')
        }
        // Only this extension's worker can respond; inbound requests are schema validated there.
        const response = raw as WorkbenchResponse
        if (response.type === 'error') throw new RequestError(response.payload.error)
        return response
    }
    return {
        async settings() {
            const response = await call({ version: 1, type: 'workbench.settings.get' })
            if (response.type !== 'workbench.settings') throw invalidResponse('Unexpected settings response.')
            return response.payload
        },
        async session(windowId: number) {
            const response = await call({ version: 1, type: 'workbench.session.get', windowId })
            if (response.type !== 'workbench.session') throw invalidResponse('Unexpected session response.')
            return response.payload
        },
        async save(windowId: number, snapshot: WorkbenchSnapshot) {
            const captured = structuredClone(snapshot)
            await queued(windowId, () => call({ version: 1, type: 'workbench.session.save', windowId, payload: captured }))
        },
        async consume(windowId: number, id: string) {
            const response = await queued(windowId, () => call({ version: 1, type: 'workbench.handoff.consume', windowId, id }))
            if (response.type !== 'workbench.session') throw invalidResponse('Unexpected handoff response.')
            return response
        },
        async handoff(snapshot: WorkbenchSnapshot) {
            const response = await call({ version: 1, type: 'workbench.handoff', payload: snapshot })
            if (response.type !== 'ok') throw invalidResponse('The workspace did not confirm receiving this task.')
        },
    }
}

export type WorkbenchClient = ReturnType<typeof createWorkbenchClient>
