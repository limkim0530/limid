import { CONSENT_STORAGE_KEY, consentRequestSchema, storedConsentSchema, type ConsentResponse, type StoredConsent } from '@limid/contracts/consent'
import { TranslationError } from '@limid/core'
import type { FetchLike } from '@limid/provider-clients/shared'
import type { StorageAreaLike } from '../platform/chrome/storage/chrome-settings-repository'
import { isExtensionPage, type MessageSenderInfo } from './extension-page'

export interface ConsentDeps {
    extensionId: string
    area: StorageAreaLike
    fetch: FetchLike
    now?: () => number
}

/**
 * Whether the user agreed to where their data goes, and the only way out of the
 * worker for it: every request to a provider or a sync server uses this
 * `fetch`, so nothing leaves without an agreement and a withdrawal ends what is
 * running. An unreadable record counts as none.
 */
export function createConsent({ extensionId, area, fetch, now = Date.now }: ConsentDeps) {
    let running = new AbortController()
    const accepted = async (): Promise<boolean> => {
        try {
            return storedConsentSchema.safeParse((await area.get(CONSENT_STORAGE_KEY))[CONSENT_STORAGE_KEY]).success
        } catch {
            return false
        }
    }
    const guardedFetch: FetchLike = async (input, init) => {
        // Taken before the record is read: a withdrawal in between ends this request as well.
        const { signal } = running
        if (!await accepted()) throw new TranslationError('CONFIG_INVALID', 'Agree to how your data is used in settings first.', { reason: 'consent-required' })
        return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal })
    }
    return {
        accepted,
        fetch: guardedFetch,
        /** Fires after an agreement or a withdrawal; on a withdrawal the running requests have been ended. */
        subscribe(listener: (accepted: boolean) => void): void {
            area.onChanged.addListener((changes) => {
                const change = changes[CONSENT_STORAGE_KEY]
                if (!change) return
                const next = storedConsentSchema.safeParse(change.newValue).success
                if (!next) {
                    running.abort()
                    running = new AbortController()
                }
                listener(next)
            })
        },
        handle(raw: unknown, sender: MessageSenderInfo): Promise<ConsentResponse> | undefined {
            const parsed = consentRequestSchema.safeParse(raw)
            if (!parsed.success || !isExtensionPage(sender, extensionId, 'options.html') && !isExtensionPage(sender, extensionId, 'sidepanel.html')) return undefined
            const request = parsed.data
            return (async () => {
                if (request.type === 'consent.set') {
                    await (request.payload.accepted ? area.set({ [CONSENT_STORAGE_KEY]: { version: 1, acceptedAt: now() } satisfies StoredConsent }) : area.remove(CONSENT_STORAGE_KEY))
                }
                return { version: 1, type: 'consent.state', payload: { accepted: await accepted() } }
            })()
        },
    }
}
