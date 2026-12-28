import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as z from 'zod/mini'
import { backupFileV1Schema, backupKeysSchema, readBackup } from './backup'
import { storedConsentSchema } from './consent'
import { historyItemV1Schema } from './history'
import { DEFAULT_SETTINGS, parseStoredSettings, settingsSchema } from './settings-schema'
import { BACKUP_FILE_FORMAT, HISTORY_FORMAT, isNewerStored, SETTINGS_FORMAT, SYNC_FORMAT, upgradeStored, VOCABULARY_FORMAT, type StoredFormat } from './stored-formats'
import { storedSyncSchema } from './sync'
import { vocabularyItemV1Schema } from './vocabulary'

const SAMPLES = new URL('../samples/', import.meta.url)
type Value = Record<string, unknown>
const read = (file: string): Value[] => JSON.parse(readFileSync(new URL(file, SAMPLES), 'utf8')) as Value[]

/** A changed consent asks again instead of being upgraded, so it has no steps. */
const CONSENT_FORMAT: StoredFormat = { key: 'version', version: 1, steps: {} }
const FORMATS: { name: string; format: StoredFormat; schema: z.ZodMiniType }[] = [
    { name: 'settings', format: SETTINGS_FORMAT, schema: settingsSchema },
    { name: 'history', format: HISTORY_FORMAT, schema: historyItemV1Schema },
    { name: 'vocabulary', format: VOCABULARY_FORMAT, schema: vocabularyItemV1Schema },
    { name: 'backup', format: BACKUP_FILE_FORMAT, schema: z.omit(z.object(backupFileV1Schema.shape), { settings: true, history: true, vocabulary: true }) },
    { name: 'sync', format: SYNC_FORMAT, schema: storedSyncSchema },
    { name: 'consent', format: CONSENT_FORMAT, schema: storedConsentSchema },
]

/** Lists a step for the rest of the test, as the version after a changed format would. */
function addStep(format: StoredFormat, from: number, step: (old: Value) => Value): void {
    format.steps[from] = step
    onTestFinished(() => { Reflect.deleteProperty(format.steps, from) })
}

describe('samples of every published version', () => {
    it.each(FORMATS)('reads all of them: $name', ({ name, format, schema }) => {
        const files = readdirSync(SAMPLES).filter((file) => new RegExp(`^${name}-\\d+\\.json$`).test(file))
        // A new version needs its own sample, and a step for the ones before.
        expect(files).toContain(`${name}-${format.version}.json`)
        for (const file of files) {
            for (const sample of read(file)) {
                expect(`${name}-${sample[format.key] as number}.json`).toBe(file)
                const current = upgradeStored(format, sample), parsed = schema.safeParse(current)
                expect(parsed.error, file).toBeUndefined()
                // A field the schema does not know would be lost without a word.
                expect(parsed.data, file).toEqual(current)
            }
        }
    })

    it.each([...FORMATS, { name: 'backup-keys', format: BACKUP_FILE_FORMAT, schema: backupKeysSchema }])('notices a changed format: $name', async ({ name, format, schema }) => {
        const described = JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), null, 2)
        await expect(`${described}\n`, `The stored format "${name}" changed.
Published already: raise its version in stored-formats.ts, list a step from the old one, add a sample, and leave the old sample and description alone.
Only a new optional field, or not published yet: update the sample, then run this test with -u.`).toMatchFileSnapshot(`../samples/${name}-${format.version}.schema.json`)
    })
})

describe('upgradeStored', () => {
    const format = (steps: StoredFormat['steps']): StoredFormat => ({ key: 'version', version: 4, steps })
    const steps: StoredFormat['steps'] = {
        2: ({ old, ...rest }) => ({ ...rest, renamed: old }),
        3: ({ renamed, ...rest }) => ({ ...rest, list: [renamed] }),
    }

    it('goes through every version in turn, gives the same result again, and leaves the value alone', () => {
        const stored = Object.freeze({ version: 2, old: 'x', kept: 1 })
        expect(upgradeStored(format(steps), stored)).toEqual({ version: 4, kept: 1, list: ['x'] })
        expect(upgradeStored(format(steps), stored)).toEqual({ version: 4, kept: 1, list: ['x'] })
        const current = { version: 4, list: [] }
        expect(upgradeStored(format(steps), current)).toBe(current)
    })

    it.each([
        ['newer', { version: 5 }], ['without a step', { version: 1, old: 'x' }], ['without a version', { old: 'x' }], ['with a version of another kind', { version: '2' }], ['between two versions', { version: 2.5 }],
        ['null', null], ['nothing', undefined], ['a list', []], ['text', 'x'],
    ])('returns what is %s as it was', (_name, raw) => {
        expect(upgradeStored(format(steps), raw)).toBe(raw)
    })

    it('returns the original when a later step fails', () => {
        const stored = { version: 2, old: 'x' }
        expect(upgradeStored(format({ ...steps, 3: () => { throw new Error('broken') } }), stored)).toBe(stored)
    })

    it('recognizes a newer version only by its number', () => {
        expect([{ version: 5 }, { version: 4 }, { version: '5' }, {}, null, undefined, 'x'].map((raw) => isNewerStored(format({}), raw))).toEqual([true, false, false, false, false, false, false])
    })
})

/** The current settings as an imagined version 2: one group had another name, and there was none for recognition. */
function olderSettings(settings: Value): Value {
    const { selection, ocr: _ocr, ...rest } = settings
    return { ...rest, schemaVersion: 2, triggers: selection }
}
const settingsStep = ({ triggers, ...rest }: Value): Value => ({ ...rest, selection: triggers, ocr: { language: 'en' } })

describe('stored settings of an older version', () => {
    it('are upgraded while reading', () => {
        const older = olderSettings(read('settings-3.json')[0]!)
        expect(() => parseStoredSettings(older)).toThrow()
        addStep(SETTINGS_FORMAT, 2, settingsStep)
        expect(parseStoredSettings(older)).toEqual({ ...read('settings-3.json')[0], ocr: { language: 'en' } })
        expect(older).toHaveProperty('triggers')
    })

    it('still have to be complete afterwards', () => {
        addStep(SETTINGS_FORMAT, 2, ({ triggers: _triggers, ...rest }) => rest)
        expect(() => parseStoredSettings(olderSettings({ ...DEFAULT_SETTINGS }))).toThrow()
    })
})

describe('backup files of other versions', () => {
    const file = (extra: Value = {}): Value => ({ ...read('backup-2.json')[1], settings: read('settings-3.json')[0], history: read('history-1.json'), vocabulary: read('vocabulary-1.json'), ...extra })

    it('reads a complete file of the first version', () => {
        expect(readBackup(file())).toEqual({ ok: true, file: file() })
    })

    it('upgrades the file, its settings and every entry', () => {
        addStep(BACKUP_FILE_FORMAT, 1, ({ words, ...rest }) => ({ ...rest, vocabulary: words }))
        addStep(SETTINGS_FORMAT, 2, settingsStep)
        addStep(HISTORY_FORMAT, 0, ({ starred, ...rest }) => ({ ...rest, favorite: starred }))
        addStep(VOCABULARY_FORMAT, 0, (word) => ({ ...word, reviewCount: 0 }))
        const { vocabulary: _vocabulary, ...current } = file()
        const older = {
            ...current, formatVersion: 1, settings: olderSettings(read('settings-3.json')[0]!),
            history: read('history-1.json').map(({ favorite, ...item }) => ({ ...item, schemaVersion: 0, starred: favorite })),
            words: read('vocabulary-1.json').map(({ reviewCount: _count, ...item }) => ({ ...item, schemaVersion: 0 })),
        }
        const before = structuredClone(older)
        expect(readBackup(older)).toEqual({ ok: true, file: file({ settings: { ...read('settings-3.json')[0], ocr: { language: 'en' } }, vocabulary: read('vocabulary-1.json').map((item) => ({ ...item, reviewCount: 0 })) }) })
        expect(older).toEqual(before)
    })

    it.each([
        ['file', file({ formatVersion: 3 })],
        ['settings', file({ settings: { ...DEFAULT_SETTINGS, schemaVersion: 4 } })],
        ['history', file({ history: [...read('history-1.json'), { schemaVersion: 2 }] })],
        ['vocabulary', file({ vocabulary: [{ schemaVersion: 2 }] })],
    ])('says that a newer version made it: %s', (_part, newer) => {
        expect(readBackup(newer)).toEqual({ ok: false, reason: 'backup-unsupported' })
    })

    it('refuses a file whose upgrade fails, without an error of its own', () => {
        const step = vi.fn(() => { throw new Error('broken') })
        addStep(HISTORY_FORMAT, 0, step)
        expect(readBackup(file({ history: [{ ...read('history-1.json')[0], schemaVersion: 0 }] }))).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(step).toHaveBeenCalledOnce()
    })
})
