import type { RuntimeRequestV1, RuntimeResponseV1, WorkbenchSnapshot } from '@limid/contracts'
import { parseAppearancePreferences } from '../appearance/appearance-values'
import { isTheme } from '../appearance/apply-theme'
import { isLocale } from '../../i18n/locale'
import { isObject, isString, parseRuntimeResponse } from '../../platform/chrome/runtime/page-settings-parser'
import { invalidResponse, RequestError } from '../../platform/chrome/runtime/request-error'
import { REGION_OVERLAY_CLOSE } from '../../platform/chrome/region-overlay'

export type RegionSession = Extract<RuntimeResponseV1, { type: 'region-capture.session' }>['payload']

/**
 * Mirrors `MAX_REGION_IMAGE_LENGTH`. Value imports of schema modules would put zod into the chunk every page
 * shares, so the overlay parses its replies structurally, like the Quick UI; a test asserts both agree.
 */
export const REGION_IMAGE_LIMIT = 48 * 1024 * 1024
const IMAGE_PREFIX = 'data:image/jpeg;base64,'

/** The overlay page's link to the worker and to the mount script in its embedder. */
export interface RegionCaptureClient {
    /** Takes the frozen capture; a second claim fails with `capture-expired`. */
    claim(session: string): Promise<RegionSession>
    /** Sends text (and a result) to the workbench; must be called synchronously in a click to open the side panel. */
    handoff(snapshot: WorkbenchSnapshot, openPanel: boolean): Promise<void>
    /** Asks the mount script to remove the overlay. */
    close(): void
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function parseOcr(raw: unknown): RegionSession['ocr'] | undefined {
    if (!isObject(raw)) return undefined
    const { language, model, useModel } = raw
    if ((language !== 'zh-Hans+en' && language !== 'en') || (useModel !== undefined && useModel !== true)) return undefined
    const base: RegionSession['ocr'] = { language, ...(useModel ? { useModel: true } : {}) }
    if (model === undefined) return base
    if (!isObject(model)) return undefined
    const { providerId, modelId, providerName, missing } = model
    if (!isString(providerId, 1, 64) || !isString(modelId, 1, 200) || !isString(providerName, 0, 100) || (missing !== undefined && missing !== true)) return undefined
    return { ...base, model: { providerId, modelId, providerName, ...(missing ? { missing: true } : {}) } }
}

function parseSession(raw: unknown): RegionSession | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined
    const value = raw as Record<string, unknown>
    const appearance = parseAppearancePreferences(value.appearance), ocr = parseOcr(value.ocr)
    if ((value.mode !== 'card' && value.mode !== 'workbench') || typeof value.image !== 'string' || !value.image.startsWith(IMAGE_PREFIX)
        || value.image.length > REGION_IMAGE_LIMIT || !isTheme(value.theme) || !isLocale(value.locale) || !appearance || !ocr) return undefined
    const session: RegionSession = { mode: value.mode, image: value.image, theme: value.theme, locale: value.locale, appearance, ocr }
    if (value.imageRect === undefined) return session
    if (typeof value.imageRect !== 'object' || value.imageRect === null) return undefined
    const { x, y, width, height, viewportWidth, viewportHeight } = value.imageRect as Record<string, unknown>
    if (!finite(x) || !finite(y) || !positive(width) || !positive(height) || !positive(viewportWidth) || !positive(viewportHeight)) return undefined
    return { ...session, imageRect: { x, y, width, height, viewportWidth, viewportHeight } }
}

export function createRegionCaptureClient(send: (message: RuntimeRequestV1) => Promise<unknown>, post: (message: unknown) => void): RegionCaptureClient {
    const call = async (request: RuntimeRequestV1): Promise<RuntimeResponseV1> => {
        const raw = await send(request)
        const type = typeof raw === 'object' && raw !== null && (raw as { version?: unknown }).version === 1 ? (raw as { type?: unknown }).type : undefined
        const session = type === 'region-capture.session' ? parseSession((raw as { payload?: unknown }).payload) : undefined
        const response: RuntimeResponseV1 | undefined = session ? { version: 1, type: 'region-capture.session', payload: session } : parseRuntimeResponse(raw)
        if (!response) throw invalidResponse('The extension returned an unexpected response.')
        if (response.type === 'error') throw new RequestError(response.payload.error)
        return response
    }
    return {
        async claim(session) {
            const response = await call({ version: 1, type: 'region-capture.claim', payload: { session } })
            if (response.type !== 'region-capture.session') throw invalidResponse('Unexpected response type.')
            return response.payload
        },
        handoff(snapshot, openPanel) {
            return call({ version: 1, type: 'region-capture.handoff', payload: { snapshot, openPanel } }).then((response) => {
                if (response.type !== 'ok') throw invalidResponse('The workspace did not confirm receiving this task.')
            })
        },
        close() {
            post({ type: REGION_OVERLAY_CLOSE })
        },
    }
}
