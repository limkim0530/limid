import {
    projectWorkbenchSettings, workbenchRequestSchema, workbenchSessionKey, workbenchSessionSchema,
    type WorkbenchResponse, type WorkbenchSession, type WorkbenchSnapshot,
} from '@limid/contracts'
import { toPublicError, TranslationError } from '@limid/core'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { isExtensionPage, isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'
import { requireFrameContext } from './frame-source'

export interface SessionArea {
    get(key: string): Promise<Record<string, unknown>>
    set(items: Record<string, unknown>): Promise<void>
}

export function createWorkbenchHandler(deps: {
    extensionId: string
    settings: SettingsRepository
    frames: FrameContextReader
    session: SessionArea
    openPanel: (windowId: number) => Promise<void>
    createId: () => string
    now?: () => number
}) {
    const queues = new Map<number, Promise<unknown>>()
    const queued = <T>(windowId: number, operation: () => Promise<T>): Promise<T> => {
        const previous = queues.get(windowId) ?? Promise.resolve()
        const result = previous.then(operation, operation)
        queues.set(windowId, result)
        void result.then(() => {
            if (queues.get(windowId) === result) queues.delete(windowId)
        }, () => {
            if (queues.get(windowId) === result) queues.delete(windowId)
        })
        return result
    }
    const read = async (windowId: number): Promise<WorkbenchSession> => {
        const key = workbenchSessionKey(windowId)
        const raw = (await deps.session.get(key))[key]
        const parsed = workbenchSessionSchema.safeParse(raw === undefined ? { schemaVersion: 2 } : raw)
        if (!parsed.success) throw new TranslationError('CONFIG_INVALID', 'The saved workspace could not be read.', { reason: 'workspace-unreadable' })
        return parsed.data
    }
    const write = async (windowId: number, session: WorkbenchSession): Promise<void> => {
        await deps.session.set({ [workbenchSessionKey(windowId)]: workbenchSessionSchema.parse(session) })
    }
    const failure = (error: unknown): WorkbenchResponse => ({ version: 1, type: 'error', payload: { error: toPublicError(error) } })
    /** Store a snapshot as the window's pending task; shared by Quick UI handoff and the context menu. */
    const enqueueHandoff = (windowId: number, snapshot: WorkbenchSnapshot, beforeWrite?: () => Promise<void>): Promise<void> => queued(windowId, async () => {
        const session = await read(windowId)
        await beforeWrite?.()
        session.pending = { id: deps.createId(), createdAt: (deps.now ?? Date.now)(), snapshot }
        await write(windowId, session)
    })

    const handle = (raw: unknown, sender: MessageSenderInfo): Promise<WorkbenchResponse> | undefined => {
        if (sender.id !== deps.extensionId) return undefined
        const parsed = workbenchRequestSchema.safeParse(raw)
        if (!parsed.success) return undefined
        const request = parsed.data
        if (request.type === 'workbench.settings.get') {
            if (!isExtensionPage(sender, deps.extensionId, 'sidepanel.html') && !isExtensionPage(sender, deps.extensionId, 'options.html')) return undefined
            return deps.settings.load().then((settings): WorkbenchResponse => ({
                version: 1, type: 'workbench.settings', payload: projectWorkbenchSettings(settings),
            })).catch(failure)
        }
        if (request.type === 'workbench.handoff') {
            const windowId = sender.tab?.windowId
            if (windowId === undefined || !Number.isInteger(windowId) || windowId < 0 || !isWebPageContentScript(sender, deps.extensionId)) return undefined
            let opened: Promise<void>
            try {
                // Must execute synchronously in the originating click's user-gesture chain.
                opened = deps.openPanel(windowId)
            } catch {
                return Promise.resolve(failure(new TranslationError('UNKNOWN', 'Could not open the side panel. Your translation is still in this card.', { reason: 'panel-open-failed' })))
            }
            return opened.then(async (): Promise<WorkbenchResponse> => {
                await enqueueHandoff(windowId, request.payload, async () => { await requireFrameContext(deps.frames, sender) })
                return { version: 1, type: 'ok' }
            }).catch((error: unknown) => failure(error instanceof TranslationError ? error : new TranslationError('UNKNOWN', 'Could not transfer this task. Your translation is still in this card.', { reason: 'handoff-failed' })))
        }
        if (!isExtensionPage(sender, deps.extensionId, 'sidepanel.html')) return undefined
        return queued(request.windowId, async (): Promise<WorkbenchResponse> => {
            const session = await read(request.windowId)
            if (request.type === 'workbench.session.save') {
                session.draft = request.payload
                await write(request.windowId, session)
            }
            let consumed: boolean | undefined
            if (request.type === 'workbench.handoff.consume') {
                consumed = session.pending?.id === request.id
                if (consumed && session.pending) {
                    session.draft = session.pending.snapshot
                    delete session.pending
                    await write(request.windowId, session)
                }
            }
            return { version: 1, type: 'workbench.session', payload: session, ...(consumed === undefined ? {} : { consumed }) }
        }).catch(failure)
    }
    return Object.assign(handle, { enqueueHandoff })
}
