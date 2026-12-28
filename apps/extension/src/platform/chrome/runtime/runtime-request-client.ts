import type { AppearancePreferences, Locale, QuickCardLayout, QuickCardPlacement, QuickCardPosition, RuntimeRequestV1, RuntimeResponseV1, SettingsProjectionV1, Theme } from '@limid/contracts'
import { parseRuntimeResponse } from './page-settings-parser'
import { invalidResponse, RequestError } from './request-error'

export { CARD_LAYOUTS, CARD_PLACEMENTS } from './page-settings-parser'

/**
 * Typed one-shot requests from untrusted contexts to the worker. Structural
 * guards only (no zod) to keep the Content Kernel small.
 */
export type SendMessageLike = (message: RuntimeRequestV1) => Promise<unknown>

/** Card preferences from the page policy; the position is only present once the user dragged a card. */
export interface QuickCardPreferences {
    layout: QuickCardLayout
    startPinned: boolean
    placement: QuickCardPlacement
    position?: QuickCardPosition
}

/**
 * Page policy: whether selection translation is allowed here, which theme and which language to use, whether
 * selections inside text controls count, whether a pointer selection opens the card at once, the card preferences, and
 * whether saved words are marked in the page text.
 */
export interface SitePolicy {
    enabled: boolean
    theme: Theme
    locale: Locale
    appearance: AppearancePreferences
    inputControls: boolean
    autoOpen: boolean
    highlight: boolean
    card: QuickCardPreferences
}

/** What the kernel assumes when the worker cannot answer: enabled, so the card can still explain the problem, everything else at its default. */
export function failOpenSitePolicy(): SitePolicy {
    return { enabled: true, theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: true, autoOpen: false, highlight: false, card: { layout: 'standard', startPinned: false, placement: 'selection' } }
}

export interface RuntimeRequestClient {
    getSettingsProjection(path?: string): Promise<SettingsProjectionV1>
    openOptions(): Promise<void>
    /** Side panel only: freeze the active tab of this window and open area selection there. */
    startRegionCapture(windowId: number): Promise<void>
    /** Only content scripts get an answer. */
    getSitePolicy(path?: string): Promise<SitePolicy>
    /** Where the user dragged the card; only content scripts get an answer. */
    setCardPosition(position: QuickCardPosition): Promise<void>
}

/** Kept as an alias: every runtime client now throws `RequestError`. */
export const RuntimeRequestError = RequestError

export function createRuntimeRequestClient(send: SendMessageLike): RuntimeRequestClient {
    const call = async (request: RuntimeRequestV1): Promise<RuntimeResponseV1> => {
        const raw = await send(request)
        const response = parseRuntimeResponse(raw)
        if (!response) {
            throw invalidResponse('The extension returned an unexpected response.')
        }
        if (response.type === 'error') {
            throw new RequestError(response.payload.error)
        }
        return response
    }

    return {
        async getSettingsProjection(path) {
            const response = await call({ version: 1, type: 'settings.projection.get', ...(path === undefined ? {} : { payload: { path } }) })
            if (response.type !== 'settings.projection') {
                throw invalidResponse('Unexpected response type.')
            }
            return response.payload
        },
        async openOptions() {
            const response = await call({ version: 1, type: 'options.open' })
            if (response.type !== 'ok') {
                throw invalidResponse('Unexpected response type.')
            }
        },
        async startRegionCapture(windowId) {
            const response = await call({ version: 1, type: 'region-capture.start', payload: { windowId } })
            if (response.type !== 'ok') {
                throw invalidResponse('Unexpected response type.')
            }
        },
        async getSitePolicy(path) {
            const response = await call({ version: 1, type: 'site-policy.get', ...(path === undefined ? {} : { payload: { path } }) })
            if (response.type !== 'site-policy') {
                throw invalidResponse('Unexpected response type.')
            }
            const { position, ...preferences } = response.payload.card
            // The parser omits undefined optionals; keep the existing exact-optional SitePolicy type as well.
            return { ...response.payload, card: { ...preferences, ...(position === undefined ? {} : { position }) } }
        },
        async setCardPosition(position) {
            const response = await call({ version: 1, type: 'quick-card.position.set', payload: position })
            if (response.type !== 'ok') {
                throw invalidResponse('Unexpected response type.')
            }
        },
    }
}
