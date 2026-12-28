import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildVocabularyExportBlob, vocabularyExportFileName, type VocabularyExportFields, type VocabularyExportFormat } from './build-vocabulary-export'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const bytesOf = async (blob: Blob): Promise<Buffer> => Buffer.from(await blob.arrayBuffer())

describe('vocabulary learning file encoding', () => {
    const rows = [
        { term: 'café, "猫" 🐈', description: '## **word**\n<tag>\t`code`\r$E=mc^2$\r\n中文 "quote" 😀\0\ud800' },
        { term: '#term', description: '' },
    ]
    const quotedRows = '"café, ""猫"" 🐈"{separator}"## **word**\n<tag>\t`code`\r$E=mc^2$\r\n中文 ""quote"" 😀\0\ufffd"\r\n"#term"{separator}""\r\n'
    it.each(['csv', 'anki'] as const)('writes complete independent %s golden bytes, MIME and a local-date name', async (format) => {
        const blob = await buildVocabularyExportBlob(rows, format)
        const expected = (format === 'csv' ? '\ufeffterm,description\r\n' : '#separator:Tab\r\n#html:false\r\n') + quotedRows.replaceAll('{separator}', format === 'csv' ? ',' : '\t')
        const bytes = await bytesOf(blob)
        expect(bytes).toEqual(Buffer.from(expected, 'utf8'))
        expect(blob.size).toBe(Buffer.byteLength(expected, 'utf8'))
        expect([...bytes.subarray(0, 3)]).toEqual(format === 'csv' ? [239, 187, 191] : [35, 115, 101])
        expect(blob.type).toBe(format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8')
        expect(vocabularyExportFileName(new Date(2026, 10, 14, 23, 59), format)).toBe(`limid-vocabulary-2026-11-14.${format === 'csv' ? 'csv' : 'txt'}`)
        expect(rows[0]!.description).toContain('\ud800')
    })

    it.each([
        ['=1+1', true], ['+SUM(1,2)', true], ['-dash', true], ['@word', true], ['  =1', true],
        ['\tword', true], ['\rword', true], ['\nword', true], ['\u00a0\ufeff\0\u001f\u007f@word', true],
        ["'=1", false], ["'\tword", false], ["  '=1", false], ['safe =1', false], ['\0safe', false], ['e\u0301', false],
    ] as const)('protects only the CSV copies of %j (protection=%s)', async (value, protect) => {
        const input = [{ term: value, description: value }]
        const csv = (await bytesOf(await buildVocabularyExportBlob(input, 'csv'))).toString('utf8')
        const anki = (await bytesOf(await buildVocabularyExportBlob(input, 'anki'))).toString('utf8')
        const protectedValue = protect ? `'${value}` : value
        expect(csv).toBe(`\ufeffterm,description\r\n"${protectedValue}","${protectedValue}"\r\n`)
        expect(anki).toBe(`#separator:Tab\r\n#html:false\r\n"${value}"\t"${value}"\r\n`)
        expect(input).toEqual([{ term: value, description: value }])
    })

    it('projects only the two supplied fields and preserves order without merging equal terms', async () => {
        const input = [{ term: 'same', description: 'first', id: 'secret-id', reviewCount: 6 }, { term: 'same', description: 'second' }]
        expect((await bytesOf(await buildVocabularyExportBlob(input, 'anki'))).toString('utf8')).toBe('#separator:Tab\r\n#html:false\r\n"same"\t"first"\r\n"same"\t"second"\r\n')
    })

    it.each([
        { input: [{ term: 1, description: 'd' }] }, { input: [{ term: 't', description: null }] }, { input: [null] }, { input: undefined },
    ])('rejects invalid fields/arrays before creating a Blob: $input', async ({ input }) => {
        const construct = vi.fn()
        vi.stubGlobal('Blob', construct)
        await expect(buildVocabularyExportBlob(input as unknown as VocabularyExportFields[], 'csv')).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
        expect(construct).not.toHaveBeenCalled()
    })
    it('rejects an unknown format and over-capacity input without constructing a file', async () => {
        await expect(buildVocabularyExportBlob([], 'other' as VocabularyExportFormat)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
        expect(() => vocabularyExportFileName(new Date(), 'other' as VocabularyExportFormat)).toThrow()
        await expect(buildVocabularyExportBlob(Array.from({ length: 10_001 }, () => ({ term: 't', description: '' })), 'anki')).rejects.toMatchObject({ error: { reason: 'backup-too-large' } })
    })

    it.each(['csv', 'anki'] as const)('constructs the actual 64 MiB %s boundary including CJK/quote overhead, and rejects +1', async (format) => {
        // Each non-ASCII pair occupies five bytes after quote escaping. Every row
        // adds eight bytes for quoted "t", delimiter, description quotes and CRLF.
        const prefixBytes = format === 'csv' ? 21 : 29
        const count = Math.floor((MAX_BACKUP_FILE_BYTES - prefixBytes - 8) / 400_008)
        const input = Array.from({ length: count }, () => ({ term: 't', description: '汉"'.repeat(80_000) }))
        input.push({ term: 't', description: 'x'.repeat(MAX_BACKUP_FILE_BYTES - prefixBytes - count * 400_008 - 8) })
        expect(input.every((row) => row.description.length <= 400_000)).toBe(true)
        const blob = await buildVocabularyExportBlob(input, format, undefined, () => Promise.resolve())
        const actual = await bytesOf(blob)
        expect(actual.byteLength).toBe(67_108_864)
        expect(blob.size).toBe(actual.byteLength)
        expect(actual.subarray(prefixBytes, prefixBytes + 13)).toEqual(Buffer.from(`"t"${format === 'csv' ? ',' : '\t'}"汉""汉`, 'utf8'))
        expect(actual.subarray(-3)).toEqual(Buffer.from('"\r\n'))
        input.at(-1)!.description += 'x'
        await expect(buildVocabularyExportBlob(input, format, undefined, () => Promise.resolve())).rejects.toMatchObject({ error: { reason: 'backup-too-large' } })
    })

    it('yields every 25 rows or one MiB first, and observes abort on both sides of a task', async () => {
        const yieldTask = vi.fn(() => Promise.resolve())
        await buildVocabularyExportBlob(Array.from({ length: 51 }, () => ({ term: 't', description: '' })), 'csv', undefined, yieldTask)
        expect(yieldTask).toHaveBeenCalledTimes(2)
        yieldTask.mockClear()
        await buildVocabularyExportBlob([{ term: 't', description: '汉'.repeat(400_000) }], 'anki', undefined, yieldTask)
        expect(yieldTask).toHaveBeenCalledOnce()
        const controller = new AbortController()
        controller.abort()
        await expect(buildVocabularyExportBlob([], 'csv', controller.signal, yieldTask)).rejects.toMatchObject({ name: 'AbortError' })
        yieldTask.mockClear()
        const next = new AbortController()
        await expect(buildVocabularyExportBlob(Array.from({ length: 25 }, () => ({ term: 't', description: '' })), 'csv', next.signal, () => {
            next.abort()
            return Promise.resolve()
        })).rejects.toMatchObject({ name: 'AbortError' })
    })
    it('checks Blob.size independently of accumulated bytes', async () => {
        const NativeBlob = Blob
        vi.stubGlobal('Blob', class extends NativeBlob { override get size(): number { return super.size + 1 } })
        await expect(buildVocabularyExportBlob([{ term: 't', description: '' }], 'csv')).rejects.toMatchObject({ error: { reason: 'backup-too-large' } })
    })
})
