import { describe, expect, it } from 'vitest'
import { runtimeRequestV1Schema, runtimeResponseV1Schema } from './runtime-request'

describe('runtime request contracts', () => {
    it('site-policy.get carries no full URL; SPA paths are optional bounded hints on the sender origin', () => {
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'site-policy.get' }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'site-policy.get', payload: { url: 'https://example.com/' } }).success).toBe(true)
        expect(JSON.stringify(runtimeRequestV1Schema.parse({ version: 1, type: 'site-policy.get', payload: { url: 'https://example.com/' } }))).not.toContain('example')
        expect(runtimeRequestV1Schema.parse({ version: 1, type: 'site-policy.get', payload: { path: '/docs/api' } })).toMatchObject({ payload: { path: '/docs/api' } })
        for (const type of ['site-policy.get', 'settings.projection.get']) {
            expect(runtimeRequestV1Schema.safeParse({ version: 1, type, payload: { path: '/' + 'a'.repeat(4096) } }).success).toBe(false)
            expect(runtimeRequestV1Schema.safeParse({ version: 1, type, payload: { path: 42 } }).success).toBe(false)
        }
    })

    it('the site-policy reply carries the verdict, theme, locale, the two selection switches, saved word marking and the card preferences', () => {
        const card = { layout: 'standard', startPinned: false, placement: 'selection' }
        const payload = { enabled: true, theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: true, autoOpen: false, highlight: false, card }
        expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'site-policy', payload }).success).toBe(true)
        expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'site-policy', payload: { ...payload, inputControls: false } }).success).toBe(true)
        const remembered = { ...payload, autoOpen: true, card: { layout: 'compact', startPinned: true, placement: 'remembered', position: { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 0 } } } }
        expect(runtimeResponseV1Schema.parse({ version: 1, type: 'site-policy', payload: remembered })).toEqual({ version: 1, type: 'site-policy', payload: remembered })
        for (const partial of [{ enabled: true, theme: 'system', locale: 'en' }, { ...payload, inputControls: 'yes' }, { ...payload, inputControls: null }, { enabled: true, theme: 'system', locale: 'en', inputControls: true }, { ...payload, autoOpen: 'yes' }, { ...payload, highlight: undefined }, { ...payload, highlight: 'yes' }, { ...payload, card: undefined }, { ...payload, card: { ...card, layout: 'mini' } }, { ...payload, card: { ...card, position: { x: { edge: 'top', offset: 0 }, y: { edge: 'top', offset: 0 } } } }]) {
            expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'site-policy', payload: partial }).success, JSON.stringify(partial)).toBe(false)
        }
        // Nothing else from the settings rides along.
        const parsed = runtimeResponseV1Schema.parse({ version: 1, type: 'site-policy', payload: { ...payload, excluded: ['private-site.example'], card: { ...card, overrides: ['private-site.example'] } } })
        expect(JSON.stringify(parsed)).not.toContain('private-site')
    })

    it('area recognition requests carry a window, a session or a workbench snapshot and nothing else', () => {
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.start', payload: { windowId: 7 } }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.start', payload: { windowId: -1 } }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.start', payload: {} }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.claim', payload: { session: 's1' } }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.claim', payload: { session: '' } }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.claim', payload: { session: 'x'.repeat(65) } }).success).toBe(false)
        const snapshot = { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.handoff', payload: { snapshot, openPanel: true } }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.handoff', payload: { snapshot: { text: 'Hello' }, openPanel: true } }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'region-capture.handoff', payload: snapshot }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'permission.request', payload: {} }).success).toBe(false)
    })

    it('the area session reply is a bounded JPEG with an optional image rectangle and the global look', () => {
        const payload = { mode: 'card', image: 'data:image/jpeg;base64,AAAA', theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, ocr: { language: 'zh-Hans+en' } }
        expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'region-capture.session', payload }).success).toBe(true)
        const imageRect = { x: -12.5, y: 4, width: 300, height: 40.25, viewportWidth: 1280, viewportHeight: 720 }
        expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'region-capture.session', payload: { ...payload, mode: 'workbench', imageRect } }).success).toBe(true)
        const model = { providerId: 'p', modelId: 'm', providerName: 'Private' }
        for (const ocr of [{ model }, { model, useModel: true }, { model: { ...model, providerName: '', missing: true } }]) {
            expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'region-capture.session', payload: { ...payload, ocr: { ...payload.ocr, ...ocr } } }).success, JSON.stringify(ocr)).toBe(true)
        }
        for (const bad of [{ ...payload, ocr: { ...payload.ocr, model: { providerId: 'p', modelId: 'm' } } }, { ...payload, ocr: { ...payload.ocr, model, useModel: false } }, { ...payload, ocr: undefined }, { ...payload, ocr: { language: 'fr' } }, { ...payload, mode: 'page' }, { ...payload, image: 'data:image/png;base64,AAAA' }, { ...payload, image: 'https://example.com/a.png' },
            { ...payload, imageRect: { ...imageRect, width: 0 } }, { ...payload, imageRect: { ...imageRect, x: Infinity } }, { ...payload, imageRect: { ...imageRect, viewportHeight: undefined } }, { ...payload, theme: undefined }]) {
            expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'region-capture.session', payload: bad }).success, JSON.stringify(bad)).toBe(false)
        }
        expect(runtimeResponseV1Schema.safeParse({ version: 1, type: 'permission.result', payload: { granted: true } }).success).toBe(false)
    })
})
