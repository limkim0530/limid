import type { Region } from '../ocr/image'
import type { RegionCaptureClient, RegionSession } from './client'
import { presetFromImageRect } from './geometry'

/** The overlay's look: global theme, interface language and appearance, never site overrides. */
export type RegionLook = Pick<RegionSession, 'theme' | 'locale' | 'appearance'>

export type OpenedCapture =
    | { ok: true; mode: RegionSession['mode']; look: RegionLook; ocr: RegionSession['ocr']; image: ImageBitmap; preset?: Region }
    | { ok: false; look?: RegionLook }

/** PNG data URL → bitmap, without putting the picture into any DOM attribute. */
export async function decodeCapture(dataUrl: string): Promise<ImageBitmap> {
    const response = await fetch(dataUrl)
    return createImageBitmap(await response.blob())
}

/**
 * Claims the frozen capture once and decodes it. A failed claim or an unreadable picture both end
 * in the "capture expired" notice; the look is kept when the claim itself worked.
 */
export async function openCapture(client: Pick<RegionCaptureClient, 'claim'>, session: string,
    decode: (dataUrl: string) => Promise<ImageBitmap> = decodeCapture): Promise<OpenedCapture> {
    let claimed: RegionSession
    try {
        if (!session) return { ok: false }
        claimed = await client.claim(session)
    } catch {
        return { ok: false }
    }
    const look: RegionLook = { theme: claimed.theme, locale: claimed.locale, appearance: claimed.appearance }
    let image: ImageBitmap
    try {
        image = await decode(claimed.image)
    } catch {
        return { ok: false, look }
    }
    const preset = claimed.imageRect ? presetFromImageRect(image, claimed.imageRect) : undefined
    return { ok: true, mode: claimed.mode, look, ocr: claimed.ocr, image, ...(preset ? { preset } : {}) }
}
