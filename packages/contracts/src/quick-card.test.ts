import { describe, expect, it } from 'vitest'
import { readBackup } from './backup'
import { MAX_QUICK_CARD_OFFSET, QUICK_CARD_POSITION_STORAGE_KEY, quickCardPositionSchema, storedQuickCardPositionSchema } from './quick-card'
import { runtimeRequestV1Schema } from './runtime-request'
import { DEFAULT_SETTINGS, settingsSchema } from './settings-schema'

const position = { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 16 } }

describe('card position contracts', () => {
    it('keeps the position under its own storage key, versioned on disk', () => {
        expect(QUICK_CARD_POSITION_STORAGE_KEY).toBe('quickCardPosition')
        expect(storedQuickCardPositionSchema.parse({ version: 1, ...position })).toEqual({ version: 1, ...position })
        expect(storedQuickCardPositionSchema.safeParse(position).success).toBe(false)
        expect(storedQuickCardPositionSchema.safeParse({ version: 2, ...position }).success).toBe(false)
    })

    it('accepts integer CSS pixels from a known edge and nothing else', () => {
        for (const offset of [0, 1, MAX_QUICK_CARD_OFFSET]) {
            expect(quickCardPositionSchema.safeParse({ x: { edge: 'left', offset }, y: { edge: 'top', offset } }).success, String(offset)).toBe(true)
        }
        for (const offset of [-1, MAX_QUICK_CARD_OFFSET + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '8', null]) {
            expect(quickCardPositionSchema.safeParse({ x: { edge: 'left', offset }, y: { edge: 'top', offset: 0 } }).success, String(offset)).toBe(false)
        }
        for (const bad of [{ x: { edge: 'top', offset: 0 }, y: { edge: 'top', offset: 0 } }, { x: { edge: 'left', offset: 0 }, y: { edge: 'left', offset: 0 } }, { x: { edge: 'left', offset: 0 } }, {}]) {
            expect(quickCardPositionSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
        }
        // Unknown keys are dropped rather than kept.
        expect(quickCardPositionSchema.parse({ ...position, url: 'https://private.example/' })).toEqual(position)
    })

    it('quick-card.position.set carries a valid position and nothing else', () => {
        expect(runtimeRequestV1Schema.parse({ version: 1, type: 'quick-card.position.set', payload: position })).toEqual({ version: 1, type: 'quick-card.position.set', payload: position })
        for (const payload of [undefined, {}, { ...position, x: { edge: 'left', offset: -8 } }, { x: { edge: 'right', offset: 20_000 }, y: position.y }]) {
            expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'quick-card.position.set', payload }).success, JSON.stringify(payload)).toBe(false)
        }
    })

    it('card preferences survive a backup round trip, the position is not part of settings', () => {
        const settings = settingsSchema.parse({ ...DEFAULT_SETTINGS, selection: { inputControls: false, autoOpen: true }, quickCard: { layout: 'compact', startPinned: true, placement: 'remembered' } })
        const read = readBackup({ format: 'limid-backup', formatVersion: 2, exportedAt: '2026-10-26T00:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false, settings })
        expect(read.ok && read.file.settings).toEqual(settings)
        expect(JSON.stringify(settings)).not.toContain('offset')
        expect(settings).not.toHaveProperty(QUICK_CARD_POSITION_STORAGE_KEY)
    })
})
