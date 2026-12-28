import { MAX_HISTORY_RESULT_LENGTH, MAX_REGION_IMAGE_LENGTH, runtimeResponseV1Schema, type RuntimeRequestV1, type WorkbenchSnapshot } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { REGION_OVERLAY_CLOSE } from '../../platform/chrome/region-overlay'
import { createRegionCaptureClient, REGION_IMAGE_LIMIT } from './client'
import { REGION_RESULT_LIMIT } from './RegionCaptureApp'
import { openCapture } from './open-capture'

const session = { mode: 'card' as const, image: 'data:image/jpeg;base64,AAAA', theme: 'dark' as const, locale: 'zh-CN' as const, appearance: { fontSize: 'default' as const, density: 'comfortable' as const, accentColor: null }, ocr: { language: 'zh-Hans+en' as const } }
const model = { providerId: 'p1', modelId: 'vision-model', providerName: 'Provider' }
const snapshot: WorkbenchSnapshot = { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }

describe('area overlay client', () => {
    it('mirrors the contract limits and accepts exactly what the session schema accepts', async () => {
        expect(REGION_IMAGE_LIMIT).toBe(MAX_REGION_IMAGE_LENGTH)
        expect(REGION_RESULT_LIMIT).toBe(MAX_HISTORY_RESULT_LENGTH)
        const rect = { x: -5, y: 0, width: 10, height: 20, viewportWidth: 100, viewportHeight: 50 }
        const candidates = [
            session, { ...session, imageRect: rect }, { ...session, mode: 'other' }, { ...session, image: 'data:image/png;base64,AAAA' }, { ...session, theme: 'blue' },
            { ...session, locale: 'fr' }, { ...session, appearance: { fontSize: 'huge', density: 'comfortable', accentColor: null } },
            { ...session, ocr: { language: 'en' } }, { ...session, ocr: undefined }, { ...session, ocr: { language: 'fr' } }, { ...session, ocr: {} },
            ...[model, { ...model, missing: true }, { ...model, missing: false }, { ...model, providerName: '' }, { ...model, providerName: 'x'.repeat(101) }, { ...model, providerId: '' }, { ...model, modelId: 'x'.repeat(201) }, { providerId: 'p1' }, 'model', null]
                .map(candidate => ({ ...session, ocr: { ...session.ocr, model: candidate } })),
            { ...session, ocr: { ...session.ocr, model, useModel: true } }, { ...session, ocr: { ...session.ocr, model, useModel: false } },
            { ...session, imageRect: { ...rect, width: 0 } }, { ...session, imageRect: { ...rect, x: Number.NaN } }, { ...session, imageRect: 'rect' },
        ]
        for (const payload of candidates) {
            const reply = { version: 1, type: 'region-capture.session', payload }
            const client = createRegionCaptureClient(async () => reply, () => undefined)
            const accepted = await client.claim('s1').then(() => true, () => false)
            expect(accepted, JSON.stringify(payload)).toBe(runtimeResponseV1Schema.safeParse(reply).success)
        }
    })

    it('claims the session and rejects malformed or failed replies', async () => {
        const sent: RuntimeRequestV1[] = []
        const replies: unknown[] = [
            { version: 1, type: 'region-capture.session', payload: session },
            { version: 1, type: 'error', payload: { error: { code: 'UNKNOWN', message: 'This capture expired.', retryable: false, reason: 'capture-expired' } } },
            { version: 1, type: 'region-capture.session', payload: { ...session, image: 'data:image/png;base64,AAAA' } },
            { version: 1, type: 'ok' },
        ]
        const client = createRegionCaptureClient(async (message) => { sent.push(message); return replies.shift() }, () => undefined)
        expect(await client.claim('s1')).toEqual(session)
        const chosen = { ...session, ocr: { ...session.ocr, model: { ...model, missing: true as const }, useModel: true as const } }
        expect(await createRegionCaptureClient(async () => ({ version: 1, type: 'region-capture.session', payload: chosen }), () => undefined).claim('s1')).toEqual(chosen)
        await expect(client.claim('s1')).rejects.toMatchObject({ error: { reason: 'capture-expired' } })
        await expect(client.claim('s1')).rejects.toMatchObject({ error: { code: 'UNKNOWN' } })
        await expect(client.claim('s1')).rejects.toMatchObject({ error: { code: 'UNKNOWN' } })
        expect(sent[0]).toEqual({ version: 1, type: 'region-capture.claim', payload: { session: 's1' } })
    })

    it('sends a handoff synchronously and asks the embedder to close', async () => {
        const sent: RuntimeRequestV1[] = []
        const posted: unknown[] = []
        const client = createRegionCaptureClient(async (message) => { sent.push(message); return { version: 1, type: 'ok' } }, (message) => posted.push(message))
        const pending = client.handoff(snapshot, true)
        expect(sent).toEqual([{ version: 1, type: 'region-capture.handoff', payload: { snapshot, openPanel: true } }])
        await pending
        client.close()
        expect(posted).toEqual([{ type: REGION_OVERLAY_CLOSE }])
    })
})

describe('opening a frozen capture', () => {
    const bitmap = { width: 2000, height: 1200 } as unknown as ImageBitmap

    it('decodes the claimed picture and turns a right-clicked image into a preset box', async () => {
        const decode = vi.fn(async () => bitmap)
        const claim = vi.fn(async () => ({ ...session, imageRect: { x: 100, y: 50, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 600 } }))
        expect(await openCapture({ claim }, 's1', decode)).toEqual({ ok: true, mode: 'card', image: bitmap, preset: { x: 200, y: 100, width: 600, height: 400 }, ocr: session.ocr,
            look: { theme: 'dark', locale: 'zh-CN', appearance: session.appearance } })
        expect(decode).toHaveBeenCalledWith(session.image)
        expect(await openCapture({ claim: async () => session }, 's1', decode)).not.toHaveProperty('preset')
    })

    it('reports an expired capture for a missing session, a failed claim or an unreadable picture', async () => {
        const claim = vi.fn(async () => session)
        expect(await openCapture({ claim }, '', async () => bitmap)).toEqual({ ok: false })
        expect(claim).not.toHaveBeenCalled()
        expect(await openCapture({ claim: async () => { throw new Error('expired') } }, 's1', async () => bitmap)).toEqual({ ok: false })
        expect(await openCapture({ claim }, 's1', async () => { throw new Error('decode') })).toEqual({ ok: false, look: { theme: 'dark', locale: 'zh-CN', appearance: session.appearance } })
    })
})
