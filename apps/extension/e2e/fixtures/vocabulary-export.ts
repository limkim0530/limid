import { chooseBackupFile } from './page-controls'
import type { Download, Page, TestInfo, Worker } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { expect } from './extension'
import { LEARNING_WORDS, learningWordsFile } from './vocabulary-export-data'
import { chooseSettingsRadio } from './options-navigation'

export type LearningFormat = 'csv' | 'anki'
export const learningSegment = (page: Page) => page.locator('[data-backup-segment="vocabulary-export"]')
export const learningButton = (page: Page) => learningSegment(page).getByRole('button', { name: /^(Export words|导出生词)$/ })
export const learningSelect = (page: Page) => learningSegment(page).locator('input[name="vocabulary-export-format"]:checked')

/** Independent quoted-delimited reader; CR/LF inside fields are retained. */
export function parseLearningBytes(buffer: Buffer, format: LearningFormat): string[][] {
    const prefix = format === 'csv' ? '\ufeffterm,description\r\n' : '#separator:Tab\r\n#html:false\r\n'
    expect(buffer.subarray(0, Buffer.byteLength(prefix))).toEqual(Buffer.from(prefix, 'utf8'))
    expect([...buffer.subarray(0, 3)]).toEqual(format === 'csv' ? [239, 187, 191] : [35, 115, 101])
    expect(buffer.byteLength).toBeLessThanOrEqual(67_108_864)
    const text = buffer.toString('utf8').slice(prefix.length)
    const rows: string[][] = []
    let offset = 0
    while (offset < text.length) {
        const fields: string[] = []
        for (let column = 0; column < 2; column += 1) {
            expect(text[offset++]).toBe('"')
            const parts: string[] = []
            for (;;) {
                const end = text.indexOf('"', offset)
                if (end < 0) throw new Error('Unterminated learning field')
                parts.push(text.slice(offset, end))
                offset = end + 1
                if (text[offset] !== '"') break
                parts.push('"')
                offset += 1
            }
            fields.push(parts.join(''))
            if (column === 0) expect(text[offset++]).toBe(format === 'csv' ? ',' : '\t')
        }
        expect(text.slice(offset, offset + 2)).toBe('\r\n')
        offset += 2
        rows.push(fields)
    }
    return rows
}
export async function readLearningDownload(download: Download, format: LearningFormat, saveAs?: string) {
    if (saveAs) await download.saveAs(saveAs)
    const buffer = readFileSync(await download.path())
    expect(download.suggestedFilename()).toMatch(format === 'csv' ? /^limid-vocabulary-\d{4}-\d{2}-\d{2}\.csv$/ : /^limid-vocabulary-\d{4}-\d{2}-\d{2}\.txt$/)
    return { fields: parseLearningBytes(buffer, format), buffer, name: download.suggestedFilename() }
}
export async function downloadWords(page: Page, format: LearningFormat, saveAs?: string) {
    await chooseSettingsRadio(learningSegment(page), /^(Learning file format|学习文件格式)$/, format)
    const [download] = await Promise.all([page.waitForEvent('download'), learningButton(page).click()])
    await expect(learningSegment(page).getByRole('status')).toHaveText(/^(Download started for \d+ words? \((CSV|Anki)\)\.|已开始下载 \d+ 个生词（(CSV|Anki)）。)$/)
    return readLearningDownload(download, format, saveAs)
}
export async function importLearningWords(page: Page) {
    const segment = page.locator('[data-backup-segment="import"]')
    await chooseBackupFile(segment.locator('input[type="file"]'), { name: 'words.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(learningWordsFile())) })
    await expect(segment.locator('[data-backup-summary]')).toBeVisible()
    await segment.getByRole('button', { name: /^(Import|导入)$/, exact: true }).click()
    await segment.getByRole('button', { name: /^(Import now|立即导入)$/, exact: true }).click()
    await expect(segment.locator('[data-backup-vocabulary-result]')).toContainText(/(Vocabulary: 8 added|生词本：新增 8 条)/)
    await expect(learningButton(page)).toBeEnabled()
    return LEARNING_WORDS
}
export async function screenshotLearning(page: Page, info: TestInfo, name: string) {
    await learningSegment(page).scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(name) })
}
export async function rawNativeRows(worker: Worker) {
    return worker.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        request.onupgradeneeded = () => request.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Native open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Native read aborted')) })
            const read = (name: string) => new Promise<unknown[]>((resolve, reject) => {
                const cursor = tx.objectStore(name).getAll()
                cursor.onsuccess = () => resolve(cursor.result as unknown[])
                cursor.onerror = () => reject(cursor.error ?? new Error('Native read failed'))
            })
            const [history, vocabulary] = await Promise.all([read('history'), read('vocabulary')])
            await done
            return { history, vocabulary }
        } finally { db.close() }
    })
}

/** Complete raw rows stay in the Worker; return a full-field digest and the exact learning columns. */
export async function nativeLearningSnapshot(worker: Worker) {
    return worker.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        request.onupgradeneeded = () => request.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Native learning proof open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Native learning proof read aborted')) })
            const read = (name: string) => new Promise<unknown[]>((resolve, reject) => {
                const query = tx.objectStore(name).getAll()
                query.onsuccess = () => resolve(query.result as unknown[])
                query.onerror = () => reject(query.error ?? new Error('Native learning proof read failed'))
            })
            const [history, vocabulary] = await Promise.all([read('history'), read('vocabulary')])
            await done
            const encoded = new TextEncoder().encode(JSON.stringify({ history, vocabulary }))
            const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))].map(value => value.toString(16).padStart(2, '0')).join('')
            const words = vocabulary as { id: string; term: string; description: string; updatedAt: number }[]
            const fields = [...words].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).map(row => [row.term, row.description])
            const snapshot = { state: { digest, bytes: encoded.byteLength, counts: { history: history.length, vocabulary: vocabulary.length } }, fields }
            return { ...snapshot, proofBytes: new TextEncoder().encode(JSON.stringify(snapshot)).byteLength }
        } finally { db.close() }
    })
}
