import { TranslationError } from '@limid/core'
import { resolveFrameSitePolicy } from '@limid/core/sites'
import type { FrameContextReader, PageFrameContext } from '../platform/chrome/frames/chrome-frame-context'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { MessageSenderInfo } from './management-handler'

export const frameContextUnavailable = (): TranslationError => new TranslationError('UNKNOWN', 'This page is temporarily unavailable. Focus the page and try again.', { reason: 'frame-context-unavailable', retryable: true })

export async function requireFrameContext(frames: FrameContextReader, sender: MessageSenderInfo, signal?: AbortSignal): Promise<PageFrameContext> {
    signal?.throwIfAborted()
    const context = await frames.resolveSender(sender, undefined, signal)
    signal?.throwIfAborted()
    if (!context) throw frameContextUnavailable()
    return context
}

/** Called at the actual fetch/write boundary, using current sites rather than an earlier projection. */
export async function requireEnabledFrame(frames: FrameContextReader, settings: Pick<SettingsRepository, 'load'>, sender: MessageSenderInfo, signal?: AbortSignal): Promise<void> {
    const context = await requireFrameContext(frames, sender, signal)
    const current = await settings.load()
    signal?.throwIfAborted()
    if (!resolveFrameSitePolicy(context.policyUrls, current.sites, current.selection).enabled) {
        throw new TranslationError('CONFIG_INVALID', 'Selection translation is disabled on this page. Check site rules in settings.', { reason: 'site-policy-disabled' })
    }
}
