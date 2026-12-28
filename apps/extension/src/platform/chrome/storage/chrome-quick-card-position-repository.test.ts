import { QUICK_CARD_POSITION_STORAGE_KEY, SETTINGS_STORAGE_KEY, type QuickCardPosition } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { fakeStorageArea, TEST_SETTINGS } from '../../../test-utils/fakes'
import { createChromeQuickCardPositionRepository } from './chrome-quick-card-position-repository'
import { createChromeSettingsRepository } from './chrome-settings-repository'

const CORNER: QuickCardPosition = { x: { edge: 'left', offset: 0 }, y: { edge: 'bottom', offset: 40 } }

describe('createChromeQuickCardPositionRepository', () => {
    it('reads nothing as undefined and round-trips a versioned value under its own key', async () => {
        const area = fakeStorageArea({ other: { untouched: true } })
        const repository = createChromeQuickCardPositionRepository(area)
        expect(await repository.load()).toBeUndefined()
        await repository.save(CORNER)
        expect(area.data).toEqual({ other: { untouched: true }, [QUICK_CARD_POSITION_STORAGE_KEY]: { version: 1, ...CORNER } })
        expect(await repository.load()).toEqual(CORNER)
    })

    it('treats a corrupt or foreign value as absent, reports its paths and keeps it until the next save', async () => {
        for (const raw of [{ version: 2, ...CORNER }, { ...CORNER }, { version: 1, x: CORNER.x, y: { edge: 'bottom', offset: 1.5 } }, 'corner']) {
            const issues: string[][] = []
            const area = fakeStorageArea({ [QUICK_CARD_POSITION_STORAGE_KEY]: raw })
            const repository = createChromeQuickCardPositionRepository(area, { onInvalid: (paths) => issues.push(paths) })
            expect(await repository.load(), JSON.stringify(raw)).toBeUndefined()
            expect(issues).toHaveLength(1)
            expect(area.data[QUICK_CARD_POSITION_STORAGE_KEY]).toEqual(raw)
        }
    })

    it('refuses to persist an invalid position', async () => {
        const area = fakeStorageArea()
        const repository = createChromeQuickCardPositionRepository(area)
        await expect(repository.save({ x: { edge: 'left', offset: -4 }, y: CORNER.y })).rejects.toThrow()
        await expect(repository.save({ x: { edge: 'top', offset: 0 }, y: CORNER.y } as unknown as QuickCardPosition)).rejects.toThrow()
        expect(area.data).toEqual({})
    })

    it('notifies on its own key only, and survives resetting the settings', async () => {
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: TEST_SETTINGS })
        const repository = createChromeQuickCardPositionRepository(area)
        const settings = createChromeSettingsRepository(area)
        let notified = 0
        const stop = repository.subscribe(() => { notified += 1 })
        await settings.save(TEST_SETTINGS)
        expect(notified).toBe(0)
        await repository.save(CORNER)
        expect(notified).toBe(1)
        await settings.reset()
        expect(await repository.load()).toEqual(CORNER)
        stop()
        await repository.save({ ...CORNER, x: { edge: 'right', offset: 8 } })
        expect(notified).toBe(1)
    })
})
