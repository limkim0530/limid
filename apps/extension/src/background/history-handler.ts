import { HISTORY_REVISION_KEY, historyRequestSchema, type HistoryResponse, type HistorySurface } from '@limid/contracts'
import { toPublicError } from '@limid/core'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { HistoryRepository } from '../platform/chrome/storage/indexeddb-history-repository'
import { isExtensionPage, isRegionCapturePage, isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import type { SessionArea } from './workbench-handler'
import { silentDiagnostics, type DiagnosticLogger } from './diagnostics'

/**
 * Which history bucket a translation port belongs to, derived from the port's
 * sender (never from the message): the Side Panel records as `workbench`,
 * content scripts on web pages as `quick`, and anything else (Options
 * connection tests, unknown senders) is not recorded.
 */
export function historySurfaceForSender(sender: MessageSenderInfo | undefined, extensionId: string): HistorySurface | undefined {
    if (sender?.id !== extensionId) return undefined
    if (isExtensionPage(sender, extensionId, 'sidepanel.html')) return 'workbench'
    // The area recognition card counts as Quick.
    if (isWebPageContentScript(sender, extensionId) || isRegionCapturePage(sender, extensionId)) return 'quick'
    return undefined
}

/** Signal open extension pages that history changed; IndexedDB has no change events of its own. */
export function bumpHistoryRevision(session: Pick<SessionArea, 'set'>, createRevision: () => string = () => crypto.randomUUID()): Promise<void> {
    return session.set({ [HISTORY_REVISION_KEY]: createRevision() })
}

export function createHistoryHandler(deps: {
    extensionId: string
    repository: HistoryRepository
    /** Read for the history limit an import batch is pruned to. */
    settings: Pick<SettingsRepository, 'load'>
    session: SessionArea
    createRevision?: () => string
    log?: DiagnosticLogger
}) {
    const failure = (error: unknown): HistoryResponse => ({ version: 1, type: 'error', payload: { error: toPublicError(error) } })
    const notify = async () => {
        try {
            await bumpHistoryRevision(deps.session, deps.createRevision)
        } catch {
            (deps.log ?? silentDiagnostics)({ event: 'history.notify-failed' })
        }
    }
    return (raw: unknown, sender: MessageSenderInfo): Promise<HistoryResponse> | undefined => {
        // Only extension pages may read or edit history; content scripts and the Quick UI cannot.
        if (!isExtensionPage(sender, deps.extensionId, 'sidepanel.html') && !isExtensionPage(sender, deps.extensionId, 'options.html')) return undefined
        const parsed = historyRequestSchema.safeParse(raw)
        if (!parsed.success) return undefined
        const request = parsed.data
        // Backup import is Options-only; the Side Panel gets no answer for it.
        if (request.type === 'history.import' && !isExtensionPage(sender, deps.extensionId, 'options.html')) return undefined
        const run = async (): Promise<HistoryResponse> => {
            switch (request.type) {
                case 'history.list':
                    return { version: 1, type: 'history.page', payload: await deps.repository.list(request.payload) }
                case 'history.stats':
                    return { version: 1, type: 'history.stats', payload: await deps.repository.stats() }
                case 'history.favorite.set': {
                    const result = await deps.repository.setFavorite(request.id, request.favorite)
                    if (result.changed) await notify()
                    return { version: 1, type: 'history.favorite', payload: result.item ? { item: result.item } : {} }
                }
                case 'history.delete':
                    if (await deps.repository.remove(request.id)) await notify()
                    return { version: 1, type: 'ok' }
                case 'history.clear':
                    if (await deps.repository.clear()) await notify()
                    return { version: 1, type: 'ok' }
                case 'history.import': {
                    const { history } = await deps.settings.load()
                    const result = await deps.repository.importMany(request.payload.items, { maxItems: history.maxItems })
                    if (result.added + result.updated + result.pruned > 0) await notify()
                    return { version: 1, type: 'history.imported', payload: result }
                }
            }
        }
        return run().catch(failure)
    }
}
