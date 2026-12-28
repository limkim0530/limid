import { runtimeRequestV1Schema, type QuickCardPosition, type RuntimeResponseV1 } from '@limid/contracts'
import { toPublicError, TranslationError } from '@limid/core'
import type { QuickCardPositionRepository } from '../platform/chrome/storage/chrome-quick-card-position-repository'
import { silentDiagnostics, type DiagnosticLogger } from './diagnostics'
import { isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'
import { requireFrameContext } from './frame-source'

function samePosition(a: QuickCardPosition | undefined, b: QuickCardPosition): boolean {
    return !!a && a.x.edge === b.x.edge && a.x.offset === b.x.offset && a.y.edge === b.y.edge && a.y.offset === b.y.offset
}

/**
 * Answers `quick-card.position.set`: where the user last dragged the selection
 * card. Like `site-policy.get`, only our content scripts on http(s) pages are
 * answered; extension pages, other extensions and senders without a tab fall
 * through and get no reply. The schema already bounded the anchor; an unchanged
 * value is not written again, so a click on the title bar never wakes every
 * open tab. Each real change reaches the open pages through the storage
 * listener in `background.ts`.
 */
export function createQuickCardHandler(deps: { extensionId: string; frames: FrameContextReader; repository: Pick<QuickCardPositionRepository, 'load' | 'save'>; log?: DiagnosticLogger }) {
    const log = deps.log ?? silentDiagnostics
    return (raw: unknown, sender: MessageSenderInfo): Promise<RuntimeResponseV1> | undefined => {
        const parsed = runtimeRequestV1Schema.safeParse(raw)
        if (!parsed.success || parsed.data.type !== 'quick-card.position.set') return undefined
        if (!isWebPageContentScript(sender, deps.extensionId)) return undefined
        const position = parsed.data.payload
        return (async (): Promise<RuntimeResponseV1> => {
            try {
                await requireFrameContext(deps.frames, sender)
                if (!samePosition(await deps.repository.load(), position)) await deps.repository.save(position)
                return { version: 1, type: 'ok' }
            } catch (error) {
                if (error instanceof TranslationError && error.reason === 'frame-context-unavailable') return { version: 1, type: 'error', payload: { error: toPublicError(error) } }
                log({ event: 'quick-card.position-failed', detail: error instanceof Error ? error.name : 'unknown' })
                return { version: 1, type: 'error', payload: { error: toPublicError(new TranslationError('STORAGE_FAILED', 'The card position could not be saved.', { cause: error })) } }
            }
        })()
    }
}
