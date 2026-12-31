import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import { timerClock } from '../fixtures/timer-clock'
import { deleteSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import { vocabularyItemV1Schema, type VocabularyItemV1 } from '@limid/contracts'
import type { BrowserContext, Page, TestInfo } from '@playwright/test'
import { blockBox, createSnapshot, downloadBackup, exportButton, holdReply as holdBackupReply, openBackup, parseDownload, releaseSnapshot, resumeReply as resumeBackupReply, seedNative, snapshotEvents, waitHeld as waitBackupReply } from '../fixtures/backup-snapshot'
import { card, expect, expectFreshWorker, selectElementText, stopExtensionWorker, test, trigger } from '../fixtures/extension'
import { CURRENT_NORMAL } from '../fixtures/history-identity-data'
import { seedHistoryIdentities, storedHistory } from '../fixtures/history-identity'
import { blockVocabularySession, chooseVocabularyFile, cleanupVocabulary, holdVocabularyReply, holdVocabularyWriteLock, importVocabulary, installVocabularyFault, openVocabulary, portEvents, releaseVocabularyReply, releaseVocabularyWriteLock, requestVocabulary, restoreVocabularyFault, storedVocabulary, vocabularyReplyEvents, vocabularyRevision, waitVocabularyReply, watchVocabularyPorts } from '../fixtures/vocabulary-consistency'
import { MERGED_VOCABULARY, NEWER_VOCABULARY, NORMAL_VOCABULARY, PARTIAL_VOCABULARY, vocabularyFile, vocabularyRow } from '../fixtures/vocabulary-consistency-data'

const rows = (page: Page) => page.locator('[data-vocabulary-id]')
const settings = (page: Page, locale: 'en' | 'zh-CN' = 'en') => page.getByRole('region', { name: locale === 'en' ? 'Vocabulary settings' : '生词本设置', exact: true })
const byId = (items: VocabularyItemV1[]) => [...items].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
const imported = (added = 0, updated = 0, skipped = 0, overflow = 0) => ({ version: 1, type: 'vocabulary.imported', payload: { added, updated, skipped, overflow } })
async function screenshot(page: Page, info: TestInfo, name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(name) })
}
async function focus(page: Page) { await page.evaluate(() => { window.dispatchEvent(new Event('focus')) }) }
async function ready(page: Page, count: number) {
    await expect(page.locator('.vocabulary-panel')).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('.vocabulary-panel .record-summary [role="status"]')).toHaveText('All vocabulary · ' + String(count) + (count === 1 ? ' word' : ' words'))
}

/** The reply-order case needs the Learning stats owner registered before the independent Data count observer. */
async function learningBeforeData(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    await openGeneralGroup(page, 'learning')
    await expect(settings(page)).toHaveAttribute('aria-busy', 'false')
    await chooseGeneralGroup(page, 'data')
    await expect(blockBox(page, 'vocabulary')).not.toHaveAccessibleName(/count unknown/)
    return page
}

test.describe('native vocabulary consistency', () => {
    for (const operation of ['collect', 'forget', 'clear', 'import'] as const) {
        test(operation + ' commits complete fields and correct success when only session notification fails, while Quick is still notified', async ({ configureProvider, context, extensionId, serviceWorker }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const options = await openBackup(context, extensionId)
            expect(await importVocabulary(options, NORMAL_VOCABULARY)).toEqual(imported(3))
            await watchVocabularyPorts(options)
            const before = await storedVocabulary(serviceWorker)
            await blockVocabularySession(serviceWorker)
            try {
                if (operation === 'collect') {
                    const entry = vocabularyRow('test-collected')
                    const reply = await requestVocabulary(options, { version: 1, type: 'vocabulary.collect', payload: { term: entry.term, description: entry.description, sourceLanguage: entry.sourceLanguage, targetLanguage: entry.targetLanguage } })
                    expect(reply.type).toBe('vocabulary.item')
                    if (reply.type !== 'vocabulary.item') throw new Error('Expected a successful collection')
                    const after = await storedVocabulary(serviceWorker)
                    expect(after.find((item) => item.id === reply.payload.item.id)).toEqual(reply.payload.item)
                    expect(reply.payload).toMatchObject({ created: true, item: { term: entry.term, description: entry.description, reviewCount: 0 } })
                    expect(after.filter((item) => item.id !== reply.payload.item.id)).toEqual(before)
                } else if (operation === 'forget') {
                    expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.forget', id: NORMAL_VOCABULARY[0]!.id })).toEqual({ version: 1, type: 'ok' })
                    expect(await storedVocabulary(serviceWorker)).toEqual(before.filter((item) => item.id !== NORMAL_VOCABULARY[0]!.id))
                } else if (operation === 'clear') {
                    expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.clear' })).toEqual({ version: 1, type: 'ok' })
                    expect(await storedVocabulary(serviceWorker)).toEqual([])
                } else {
                    expect(await importVocabulary(options, NEWER_VOCABULARY)).toEqual(imported(0, 3))
                    expect(await storedVocabulary(serviceWorker)).toEqual(byId(MERGED_VOCABULARY))
                }
                await expect.poll(() => portEvents(options)).toHaveLength(1)
            } finally { await cleanupVocabulary(serviceWorker) }
        })
    }

    test('Quick collection and deletion preserve current card success and broadcast propagation despite session failure', async ({ configureProvider, openFixturePage, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-word', language: 'en' })
        const options = await openBackup(context, extensionId)
        const panel = await openVocabulary(context, extensionId)
        await ready(panel, 0)
        const source = await openFixturePage('word')
        await selectElementText(source, '#word')
        await trigger(source).click()
        await expect(card(source)).toHaveAttribute('data-status', 'completed')
        await blockVocabularySession(serviceWorker)
        try {
            const save = card(source).getByRole('button', { name: /Save word|Saved|Saving/ })
            await save.click()
            await expect(save).toHaveAccessibleName('Saved')
            const saved = await storedVocabulary(serviceWorker)
            expect(saved).toHaveLength(1)
            expect(saved[0]).toMatchObject({ term: 'Serendipity', reviewCount: 0 })
            await panel.bringToFront()
            await focus(panel)
            await ready(panel, 1)
            await deleteSavedRecord(rows(panel).first())
            await ready(panel, 0)
            await expect(save).toHaveAccessibleName('Save word')
            expect(await storedVocabulary(serviceWorker)).toEqual([])
            expect(server.requests).toHaveLength(1)
            await focus(options)
            await chooseGeneralGroup(options, 'learning')
            await expect(settings(options)).toContainText('0 words saved.')
        } finally { await cleanupVocabulary(serviceWorker) }
    })

    test('auto-collect, touch and explicit review still commit only once without replaying Provider or restarting a round', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-word', language: 'en' })
        const options = await openBackup(context, extensionId)
        await chooseGeneralGroup(options, 'learning')
        await options.getByRole('checkbox', { name: 'Automatically save single words you look up', exact: true }).check()
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
        const panel = await context.newPage()
        await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        await blockVocabularySession(serviceWorker)
        try {
            for (const index of [0, 1]) {
                await panel.locator('#workbench-input').fill('serendipity')
                await panel.locator('.run-bar').getByRole('button', { name: 'Translate', exact: true }).click()
                await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
                const saved = await storedVocabulary(serviceWorker)
                expect(saved).toHaveLength(1)
                expect(saved[0]?.reviewCount).toBe(index)
            }
            const before = (await storedVocabulary(serviceWorker))[0]!
            await panel.getByRole('button', { name: 'Vocabulary', exact: true }).click()
            await ready(panel, 1)
            await panel.getByRole('button', { name: 'Start review', exact: true }).click()
            const review = panel.locator('.vocabulary-review')
            await expect(review).toContainText('serendipity')
            await review.getByRole('button', { name: 'Reveal answer', exact: true }).click()
            await expect.poll(async () => (await storedVocabulary(serviceWorker))[0]?.reviewCount).toBe(2)
            const after = (await storedVocabulary(serviceWorker))[0]!
            expect(after).toEqual({ ...before, updatedAt: after.updatedAt, reviewCount: 2 })
            await focus(panel)
            await panel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
            await expect(review).toContainText('serendipity')
            expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.type === 'review')).toHaveLength(1)
            await review.getByRole('button', { name: 'Back to vocabulary', exact: true }).click()
            await ready(panel, 1)
            expect(await requestVocabulary(panel, { version: 1, type: 'vocabulary.review', id: 'missing' })).toEqual({ version: 1, type: 'vocabulary.reviewed', payload: {} })
            expect(server.requests).toHaveLength(1)
        } finally { await cleanupVocabulary(serviceWorker) }
    })

    test('no-ops and read-only snapshots do not change revisions/Ports, including the actual 10000 capacity', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        test.setTimeout(120000)
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await watchVocabularyPorts(options)
        const initial = await vocabularyRevision(options)
        expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.clear' })).toEqual({ version: 1, type: 'ok' })
        expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.forget', id: 'missing' })).toEqual({ version: 1, type: 'ok' })
        expect(await vocabularyRevision(options)).toEqual(initial)
        expect(await portEvents(options)).toEqual([])
        await seedNative(serviceWorker, { vocabulary: 10000 })
        const before = await storedVocabulary(serviceWorker)
        expect(await importVocabulary(options, [before[0]!])).toEqual(imported(0, 0, 1))
        expect(await importVocabulary(options, [vocabularyRow('test-overflow')])).toEqual(imported(0, 0, 0, 1))
        expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.stats' })).toEqual({ version: 1, type: 'vocabulary.stats', payload: { count: 10000 } })
        await requestVocabulary(options, { version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        const snapshot = await createSnapshot(options, { history: false, vocabulary: true })
        expect(snapshot.counts.vocabulary).toBe(10000)
        await releaseSnapshot(options, snapshot.token)
        expect(await storedVocabulary(serviceWorker)).toEqual(before)
        expect(await vocabularyRevision(options)).toEqual(initial)
        expect(await portEvents(options)).toEqual([])
        expect(server.requests).toHaveLength(0)
    })

    for (const operation of ['forget', 'clear'] as const) {
        test(operation + ' determines changed inside the queued native write transaction after a second connection commits', async ({ configureProvider, context, extensionId, serviceWorker }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const options = await openBackup(context, extensionId)
            await watchVocabularyPorts(options)
            const initial = await vocabularyRevision(options)
            await holdVocabularyWriteLock(serviceWorker, operation === 'forget' ? [NORMAL_VOCABULARY[0]!] : NORMAL_VOCABULARY, operation)
            let settled = false
            const pending = requestVocabulary(options, operation === 'forget' ? { version: 1, type: 'vocabulary.forget', id: NORMAL_VOCABULARY[0]!.id } : { version: 1, type: 'vocabulary.clear' }).then((reply) => { settled = true; return reply })
            try {
                await expect.poll(() => serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EVocabularyLock?: { queued: boolean } }).__limidE2EVocabularyLock?.queued)).toBe(true)
                expect(settled).toBe(false)
                expect(await vocabularyRevision(options)).toEqual(initial)
                await releaseVocabularyWriteLock(serviceWorker)
                expect(await pending).toEqual({ version: 1, type: 'ok' })
                expect(await storedVocabulary(serviceWorker)).toEqual([])
                expect(typeof await vocabularyRevision(options)).toBe('string')
                await expect.poll(() => portEvents(options)).toHaveLength(1)
            } finally { await cleanupVocabulary(serviceWorker) }
        })
    }

    test('genuine asynchronous unique-index failure rolls back the entire batch and waits for abort before the next queued digest', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await importVocabulary(options, NORMAL_VOCABULARY)
        await watchVocabularyPorts(options)
        const before = await storedVocabulary(serviceWorker)
        await installVocabularyFault(serviceWorker, 'put', { term: 'test-fault', asynchronous: true })
        await serviceWorker.evaluate(() => {
            const scope = globalThis as typeof globalThis & { __limidE2EVocabularyFault?: { phase: string }; __limidE2EVocabularyDigest?: { phases: string[]; restore(): void } }
            const original = crypto.subtle.digest.bind(crypto.subtle)
            const control = { phases: [] as string[], restore() { crypto.subtle.digest = original; delete scope.__limidE2EVocabularyDigest } }
            scope.__limidE2EVocabularyDigest = control
            const recoveryKey = JSON.stringify(['limid.vocabulary-key', 2, 'en', 'test-recovery'])
            crypto.subtle.digest = (algorithm, data) => {
                if (data instanceof Uint8Array && new TextDecoder().decode(data) === recoveryKey) control.phases.push(scope.__limidE2EVocabularyFault?.phase ?? 'missing')
                return original(algorithm, data)
            }
        })
        try {
            const [failure, recovery] = await Promise.all([
                importVocabulary(options, [vocabularyRow('test-before-fault'), PARTIAL_VOCABULARY[100]!]),
                requestVocabulary(options, { version: 1, type: 'vocabulary.collect', payload: { term: 'test-recovery', description: 'Recovered.', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } }),
            ])
            expect(failure).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'vocabulary-failed' } } })
            expect(recovery.type).toBe('vocabulary.item')
            if (recovery.type !== 'vocabulary.item') throw new Error('Recovery did not commit')
            const after = await storedVocabulary(serviceWorker)
            expect(after.filter((item) => item.id !== recovery.payload.item.id)).toEqual(before)
            expect(after.find((item) => item.id === recovery.payload.item.id)).toEqual(recovery.payload.item)
            expect(await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EVocabularyDigest?: { phases: string[] } }).__limidE2EVocabularyDigest?.phases)).toEqual(['aborted'])
            await expect.poll(() => portEvents(options)).toHaveLength(1)
        } finally { await cleanupVocabulary(serviceWorker) }
    })

    test('real 101-row import keeps the first notified-failed batch successful, rolls back only the later native failure, and recovers without replay', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await watchVocabularyPorts(options)
        await blockVocabularySession(serviceWorker)
        await installVocabularyFault(serviceWorker, 'put', { term: 'test-fault', asynchronous: true })
        try {
            await chooseVocabularyFile(options, vocabularyFile(PARTIAL_VOCABULARY))
            const segment = options.locator('[data-backup-segment="import"]')
            await expect(segment.getByRole('alert')).toContainText('The vocabulary could not be updated.')
            await expect(segment).toContainText('100 added')
            expect(await storedVocabulary(serviceWorker)).toEqual(byId(PARTIAL_VOCABULARY.slice(0, 100)))
            expect(await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EVocabularyFault?: { phase: string } }).__limidE2EVocabularyFault?.phase)).toBe('aborted')
            await expect.poll(() => portEvents(options)).toHaveLength(1)
            await restoreVocabularyFault(serviceWorker)
            await chooseVocabularyFile(options, vocabularyFile(PARTIAL_VOCABULARY))
            await expect(segment).toContainText('Vocabulary: 1 added, 0 updated, 100 skipped.')
            expect(await storedVocabulary(serviceWorker)).toEqual(byId(PARTIAL_VOCABULARY))
            await expect.poll(() => portEvents(options)).toHaveLength(2)
            await blockBox(options, 'settings').uncheck()
            await blockBox(options, 'history').uncheck()
            const downloaded = await downloadBackup(options)
            expect(byId(downloaded.file.vocabulary ?? [])).toEqual(byId(PARTIAL_VOCABULARY))
            expect(downloaded.file.formatVersion).toBe(2)
            expect(server.requests).toHaveLength(0)
        } finally { await cleanupVocabulary(serviceWorker) }
    })
})

test.describe('native read/write reply order', () => {
    for (const outcome of ['success', 'failure'] as const) {
        test('search invalidates held old list ' + outcome + ' inside the exact debounce interval', async ({ configureProvider, context, extensionId, serviceWorker }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const options = await openBackup(context, extensionId)
            await importVocabulary(options, NORMAL_VOCABULARY)
            const panel = await openVocabulary(context, extensionId)
            await ready(panel, 3)
            const clock = await timerClock(panel, extensionId, { delays: [200] })
            await holdVocabularyReply(serviceWorker, 'list')
            if (outcome === 'failure') await installVocabularyFault(serviceWorker, 'cursor')
            try {
                await focus(panel)
                await waitVocabularyReply(serviceWorker, 'list')
                await panel.getByRole('searchbox').fill('test-beta')
                await releaseVocabularyReply(serviceWorker, 'list')
                await clock.runFor(199)
                await expect(panel.getByRole('searchbox')).toHaveValue('test-beta')
                await expect(rows(panel)).toHaveCount(0)
                await expect(panel.locator('.vocabulary-panel [role="alert"]')).toHaveCount(0)
                await expect(panel.locator('.vocabulary-panel')).toHaveAttribute('aria-busy', 'true')
                expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.query === 'test-beta')).toHaveLength(0)
                await clock.runFor(1)
                await ready(panel, 3)
                await expect(rows(panel)).toHaveCount(1)
                await expect(rows(panel).first().locator('.vocabulary-term')).toHaveText('test-beta')
                expect(await storedVocabulary(serviceWorker)).toEqual(byId(NORMAL_VOCABULARY))
            } finally { await clock.dispose(); await cleanupVocabulary(serviceWorker) }
        })
    }

    test('duplicate pagination sends one native request, and neither a cursor nor a held append crosses the new query', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        const data = Array.from({ length: 40 }, (_, index) => vocabularyRow('test-page-' + String(index).padStart(3, '0'), index))
        await importVocabulary(options, data)
        const panel = await openVocabulary(context, extensionId)
        await ready(panel, 40)
        await expect(rows(panel)).toHaveCount(30)
        await holdVocabularyReply(serviceWorker, 'list')
        try {
            await panel.evaluate(() => {
                const button = [...document.querySelectorAll<HTMLButtonElement>('.vocabulary-panel button')].find((node) => node.textContent === 'Load more')
                if (!button) throw new Error('Missing native paging button')
                button.click()
                button.click()
            })
            await waitVocabularyReply(serviceWorker, 'list')
            expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.type === 'list' && event.cursor)).toHaveLength(1)
            await panel.getByRole('searchbox').fill('test-page-000')
            await ready(panel, 40)
            await expect(rows(panel)).toHaveCount(1)
            await releaseVocabularyReply(serviceWorker, 'list')
            await expect(rows(panel).first().locator('.vocabulary-term')).toHaveText('test-page-000')
            expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.query === 'test-page-000' && event.cursor)).toHaveLength(0)
            expect(await rows(panel).evaluateAll((elements) => new Set(elements.map((element) => element.getAttribute('data-vocabulary-id'))).size)).toBe(1)
        } finally { await cleanupVocabulary(serviceWorker) }
    })

    test('deleting a word added with Load more keeps the loaded pages and moves the focus to the next word', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await importVocabulary(options, Array.from({ length: 95 }, (_, index) => vocabularyRow('test-page-' + String(index).padStart(3, '0'), index)))
        const panel = await openVocabulary(context, extensionId)
        await ready(panel, 95)
        await expect(rows(panel)).toHaveCount(30)
        await panel.getByRole('button', { name: 'Load more', exact: true }).click()
        await expect(rows(panel)).toHaveCount(60)
        const row = (term: string) => rows(panel).filter({ has: panel.locator('.vocabulary-term', { hasText: term }) })
        await deleteSavedRecord(row('test-page-050'))
        await ready(panel, 94)
        await expect(row('test-page-050')).toHaveCount(0)
        await expect(rows(panel)).toHaveCount(60)
        await expect(row('test-page-049').locator('.record-disclosure')).toBeFocused()
        await expect(row('test-page-049')).toBeInViewport()
    })

    for (const operation of ['forget', 'clear'] as const) {
        test('a held pre-' + operation + ' page cannot replace the active owner post-write refresh without session events', async ({ configureProvider, context, extensionId, serviceWorker }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const options = await openBackup(context, extensionId)
            await importVocabulary(options, NORMAL_VOCABULARY)
            const panel = await openVocabulary(context, extensionId)
            await ready(panel, 3)
            await blockVocabularySession(serviceWorker)
            await holdVocabularyReply(serviceWorker, 'list')
            try {
                await focus(panel)
                await waitVocabularyReply(serviceWorker, 'list')
                if (operation === 'forget') await deleteSavedRecord(panel.locator('[data-vocabulary-id="' + NORMAL_VOCABULARY[0]!.id + '"]'))
                else {
                    await panel.getByRole('button', { name: 'Clear all', exact: true }).click()
                    await panel.getByRole('button', { name: 'Delete all words', exact: true }).click()
                }
                await ready(panel, operation === 'forget' ? 2 : 0)
                await releaseVocabularyReply(serviceWorker, 'list')
                await ready(panel, operation === 'forget' ? 2 : 0)
                expect(await storedVocabulary(serviceWorker)).toEqual(operation === 'forget' ? byId(NORMAL_VOCABULARY.slice(1)) : [])
                await expect(rows(panel)).toHaveCount(operation === 'forget' ? 2 : 0)
            } finally { await cleanupVocabulary(serviceWorker) }
        })
    }

    test('simultaneous held old list/clear reply defers all read intentions, rejects busy actions and sees a later concurrent addition', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await importVocabulary(options, NORMAL_VOCABULARY)
        const panel = await openVocabulary(context, extensionId)
        await ready(panel, 3)
        await blockVocabularySession(serviceWorker)
        await holdVocabularyReply(serviceWorker, 'list')
        await holdVocabularyReply(serviceWorker, 'clear')
        try {
            await focus(panel)
            await waitVocabularyReply(serviceWorker, 'list')
            await panel.getByRole('button', { name: 'Clear all', exact: true }).click()
            await panel.getByRole('button', { name: 'Delete all words', exact: true }).click()
            await waitVocabularyReply(serviceWorker, 'clear')
            expect(await storedVocabulary(serviceWorker)).toEqual([])
            const countBefore = (await vocabularyReplyEvents(serviceWorker)).filter((event) => event.type === 'list').length
            await panel.getByRole('searchbox').fill('test-alpha')
            await focus(panel)
            await panel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
            await expect(panel.getByRole('button', { name: 'Keep', exact: true })).toBeDisabled()
            await panel.locator('.history-clear-confirm').press('Escape')
            await expect(panel.locator('.history-clear-confirm')).toBeVisible()
            expect(await importVocabulary(options, [NORMAL_VOCABULARY[0]!])).toEqual(imported(1))
            expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.type === 'list')).toHaveLength(countBefore)
            expect((await vocabularyReplyEvents(serviceWorker)).filter((event) => event.type === 'clear')).toHaveLength(1)
            await releaseVocabularyReply(serviceWorker, 'clear')
            await ready(panel, 1)
            await expect(rows(panel).first().locator('.vocabulary-term')).toHaveText('test-alpha')
            await releaseVocabularyReply(serviceWorker, 'list')
            await ready(panel, 1)
            await expect(rows(panel)).toHaveCount(1)
            expect(await storedVocabulary(serviceWorker)).toEqual([NORMAL_VOCABULARY[0]!])
        } finally { await cleanupVocabulary(serviceWorker) }
    })

    for (const outcome of ['success', 'failure'] as const) {
        test('Options retains fresh count after held old stats ' + outcome + ' and focus recovery of missed notifications', async ({ configureProvider, context, extensionId, serviceWorker }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const first = await learningBeforeData(context, extensionId)
            await importVocabulary(first, NORMAL_VOCABULARY)
            await focus(first)
            await chooseGeneralGroup(first, 'learning')
            await expect(settings(first)).toContainText('3 words saved.')
            const second = await openBackup(context, extensionId)
            await blockVocabularySession(serviceWorker)
            await holdVocabularyReply(serviceWorker, 'stats')
            if (outcome === 'failure') await installVocabularyFault(serviceWorker, 'count')
            try {
                await focus(first)
                await waitVocabularyReply(serviceWorker, 'stats')
                await chooseGeneralGroup(first, 'learning')
                await expect(settings(first)).toHaveAttribute('aria-busy', 'true')
                expect(await requestVocabulary(second, { version: 1, type: 'vocabulary.clear' })).toEqual({ version: 1, type: 'ok' })
                await focus(first)
                await chooseGeneralGroup(first, 'learning')
                await expect(settings(first)).toContainText('0 words saved.')
                await chooseGeneralGroup(first, 'data')
                await expect(blockBox(first, 'vocabulary')).toHaveAccessibleName('Vocabulary · 0 entries')
                await releaseVocabularyReply(serviceWorker, 'stats')
                await chooseGeneralGroup(first, 'learning')
                await expect(settings(first)).toContainText('0 words saved.')
                await chooseGeneralGroup(first, 'learning')
                await expect(settings(first).getByRole('alert')).toHaveCount(0)
                expect(await storedVocabulary(serviceWorker)).toEqual([])
            } finally { await cleanupVocabulary(serviceWorker) }
        })
    }

    test('focus/visible only recovers live counts during a frozen export, with one capture and an unchanged actual V1 download', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const first = await openBackup(context, extensionId)
        await importVocabulary(first, NORMAL_VOCABULARY)
        const second = await openBackup(context, extensionId)
        await blockBox(first, 'settings').uncheck()
        await blockBox(first, 'history').uncheck()
        await blockVocabularySession(serviceWorker)
        await holdBackupReply(serviceWorker, 'page', 0)
        try {
            const download = first.waitForEvent('download')
            await exportButton(first).click()
            await waitBackupReply(serviceWorker, 'page')
            await chooseGeneralGroup(first, 'learning')
            expect(await importVocabulary(second, [vocabularyRow('test-concurrent')])).toEqual(imported(1))
            await focus(first)
            await first.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
            await chooseGeneralGroup(first, 'data')
            await expect(blockBox(first, 'vocabulary')).toHaveAccessibleName('Vocabulary · 4 entries')
            await chooseGeneralGroup(first, 'learning')
            await expect(settings(first)).toContainText('4 words saved.')
            expect((await snapshotEvents(serviceWorker)).filter((event) => event === 'backup.snapshot.create')).toHaveLength(1)
            await resumeBackupReply(serviceWorker)
            const file = await parseDownload(await download)
            expect(byId(file.file.vocabulary ?? [])).toEqual(byId(NORMAL_VOCABULARY))
            expect((await snapshotEvents(serviceWorker)).filter((event) => event === 'backup.snapshot.create')).toHaveLength(1)
            expect(await storedVocabulary(serviceWorker)).toHaveLength(4)
            expect(server.requests).toHaveLength(0)
        } finally { await resumeBackupReply(serviceWorker); await cleanupVocabulary(serviceWorker) }
    })

    test('current v3 explicit history and vocabulary fields survive read-only export and real Worker restart while revision stays notification-only', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await options.evaluate(() => chrome.storage.session.set({ 'vocabulary.revision': 42 }))
        expect(await importVocabulary(options, NORMAL_VOCABULARY)).toEqual(imported(3))
        const firstToken = await vocabularyRevision(options)
        expect(typeof firstToken).toBe('string')
        await seedHistoryIdentities(serviceWorker, [CURRENT_NORMAL], false)
        const beforeHistory = await storedHistory(serviceWorker)
        const beforeVocabulary = await storedVocabulary(serviceWorker)
        const downloaded = await downloadBackup(options)
        expect(byId(downloaded.file.vocabulary ?? [])).toEqual(byId(NORMAL_VOCABULARY))
        expect(await storedHistory(serviceWorker)).toEqual(beforeHistory)
        expect(await storedVocabulary(serviceWorker)).toEqual(beforeVocabulary)
        await stopExtensionWorker(context, serviceWorker, options)
        await options.reload()
        await expectFreshWorker(context, serviceWorker)
        await openGeneralGroup(options, 'learning')
        const current = context.serviceWorkers().find((worker) => worker.url() === serviceWorker.url())!
        expect(await storedHistory(current)).toEqual(beforeHistory)
        expect(await storedVocabulary(current)).toEqual(beforeVocabulary)
        expect(await importVocabulary(options, NORMAL_VOCABULARY)).toEqual(imported(0, 0, 3))
        const entry = vocabularyRow('test-after-restart')
        const collected = await requestVocabulary(options, { version: 1, type: 'vocabulary.collect', payload: { term: entry.term, description: entry.description, sourceLanguage: entry.sourceLanguage, targetLanguage: entry.targetLanguage } })
        expect(collected.type).toBe('vocabulary.item')
        const secondToken = await vocabularyRevision(options)
        expect(typeof secondToken).toBe('string')
        expect(secondToken).not.toBe(firstToken)
        const physical = await storedVocabulary(current)
        expect(physical.filter((item) => item.id.startsWith('file-test-'))).toEqual(beforeVocabulary)
        for (const item of physical) expect(vocabularyItemV1Schema.safeParse(item).success).toBe(true)
        expect(server.requests).toHaveLength(0)
    })
})

test.describe('native boundaries and visible states', () => {
    test('real content scripts cannot read/clear/import/review all vocabulary or create Options-only snapshots', async ({ configureProvider, openFixturePage, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const options = await openBackup(context, extensionId)
        await importVocabulary(options, NORMAL_VOCABULARY)
        const before = await storedVocabulary(serviceWorker)
        const revision = await vocabularyRevision(options)
        const source = await openFixturePage('word')
        const inspector = await context.newCDPSession(source)
        const worlds: { id: number }[] = []
        inspector.on('Runtime.executionContextCreated', (event: { context: { id: number } }) => { worlds.push(event.context) })
        await inspector.send('Runtime.enable')
        let worldId: number | undefined
        await expect.poll(async () => {
            for (const world of worlds) {
                const result = await inspector.send('Runtime.evaluate', { expression: 'globalThis.chrome?.runtime?.id', contextId: world.id, returnByValue: true }) as { result: { value?: unknown } }
                if (result.result.value === extensionId) { worldId = world.id; return true }
            }
            return false
        }).toBe(true)
        if (worldId === undefined) throw new Error('The extension content execution context was not found')
        const requests = [
            { version: 1, type: 'vocabulary.list', payload: { limit: 30 } }, { version: 1, type: 'vocabulary.stats' }, { version: 1, type: 'vocabulary.clear' },
            { version: 1, type: 'vocabulary.import', payload: { items: [NORMAL_VOCABULARY[0]] } }, { version: 1, type: 'vocabulary.sample' },
            { version: 1, type: 'vocabulary.review', id: NORMAL_VOCABULARY[0]!.id }, { version: 1, type: 'backup.snapshot.create', payload: { history: false, vocabulary: true } },
        ]
        try {
            for (const request of requests) {
                const response = await inspector.send('Runtime.evaluate', {
                    expression: 'chrome.runtime.sendMessage(' + JSON.stringify(request) + ').then(value => Boolean(value), () => false)',
                    contextId: worldId, awaitPromise: true, returnByValue: true,
                }) as { result: { value?: unknown } }
                expect(response.result.value).toBe(false)
            }
            expect(await storedVocabulary(serviceWorker)).toEqual(before)
            expect(await vocabularyRevision(options)).toEqual(revision)
        } finally { await inspector.detach() }
    })

    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024 },
        { locale: 'en', theme: 'dark', width: 320 },
        { locale: 'zh-CN', theme: 'light', width: 320 },
        { locale: 'zh-CN', theme: 'dark', width: 1024 },
    ] as const) {
        test('keyboard confirmation, committed/read error separation and two screenshots ' + variant.locale + ' ' + variant.theme + ' ' + String(variant.width), async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme })
            const options = await openBackup(context, extensionId, variant.locale)
            await options.setViewportSize({ width: variant.width, height: 800 })
            await importVocabulary(options, NORMAL_VOCABULARY)
            const panel = await openVocabulary(context, extensionId, variant.locale)
            await panel.setViewportSize({ width: variant.width, height: 800 })
            await expect(rows(panel)).toHaveCount(3)
            await expect(panel.locator('.vocabulary-panel')).toHaveAttribute('aria-busy', 'false')
            const clearName = variant.locale === 'en' ? 'Clear all' : '全部清除'
            const deleteAll = variant.locale === 'en' ? 'Delete all words' : '删除全部单词'
            const keep = variant.locale === 'en' ? 'Keep' : '保留'
            const confirmText = variant.locale === 'en' ? 'Delete all saved words? This cannot be undone.' : '删除全部生词？此操作无法撤销。'
            const section = settings(options, variant.locale)
            const settingsClear = variant.locale === 'en' ? 'Clear vocabulary' : '清空生词本'
            await blockVocabularySession(serviceWorker)
            try {
                if (variant.locale === 'en') {
                    await panel.getByRole('searchbox').fill('no-synthetic-match')
                    await expect(panel.locator('.vocabulary-panel')).toHaveAttribute('aria-busy', 'false')
                    await expect(panel.getByText('No words match your search.', { exact: true })).toBeVisible()
                    await expect(rows(panel)).toHaveCount(0)
                    await expect(panel.locator('.vocabulary-panel .record-summary [role="status"]')).toHaveText('All vocabulary · 3 words')
                } else {
                    await installVocabularyFault(serviceWorker, 'delete')
                    const details = await showRecordDetails(panel.locator('[data-vocabulary-id="' + NORMAL_VOCABULARY[0]!.id + '"]'))
                    const remove = details.getByRole('button', { name: '删除', exact: true })
                    await remove.focus()
                    await remove.press('Enter')
                    await expect(panel.locator('.vocabulary-panel [role="alert"]')).toContainText('无法更新生词本。')
                    await expect(panel.locator('.vocabulary-panel')).toHaveAttribute('aria-busy', 'false')
                    await expect(remove).toBeFocused()
                    expect(await storedVocabulary(serviceWorker)).toEqual(byId(NORMAL_VOCABULARY))
                    await restoreVocabularyFault(serviceWorker)
                }
                const clear = panel.getByRole('button', { name: clearName, exact: true })
                await expect(clear).toBeEnabled()
                await clear.focus()
                await clear.press('Enter')
                await expect(panel.getByRole('group', { name: confirmText, exact: true })).toBeVisible()
                await expect(panel.getByRole('button', { name: deleteAll, exact: true })).toBeFocused()
                await panel.getByRole('button', { name: keep, exact: true }).press('Enter')
                await expect(clear).toBeFocused()
                await clear.press('Enter')
                await panel.getByRole('button', { name: deleteAll, exact: true }).press('Escape')
                await expect(clear).toBeFocused()
                await clear.press('Enter')
                await screenshot(panel, info, 'test-vocabulary-' + variant.locale + '-' + variant.theme + '-' + String(variant.width) + '.png')
                expect(await storedVocabulary(serviceWorker)).toEqual(byId(NORMAL_VOCABULARY))

                await options.bringToFront()
                await focus(options)
                await chooseGeneralGroup(options, 'learning')
                await expect(section).toHaveAttribute('aria-busy', 'false')
                await expect(section).toContainText(variant.locale === 'en' ? '3 words saved.' : '已收藏 3 个单词。')
                const optionsClear = section.getByRole('button', { name: settingsClear, exact: true })
                await optionsClear.focus()
                await optionsClear.press('Enter')
                await section.getByRole('button', { name: keep, exact: true }).press('Enter')
                await expect(optionsClear).toBeFocused()
                await optionsClear.press('Enter')
                if (variant.locale === 'zh-CN') await holdVocabularyReply(serviceWorker, 'clear')
                await section.getByRole('button', { name: deleteAll, exact: true }).press('Enter')
                if (variant.locale === 'zh-CN') {
                    await waitVocabularyReply(serviceWorker, 'clear')
                    expect(await storedVocabulary(serviceWorker)).toEqual([])
                    await installVocabularyFault(serviceWorker, 'count')
                    await releaseVocabularyReply(serviceWorker, 'clear')
                    await expect(section.getByRole('status')).toHaveText('生词本已清空。')
                    await expect(section.getByRole('alert')).toContainText('无法获取单词数。')
                    await expect(section.getByRole('button', { name: '重试', exact: true })).toBeFocused()
                } else {
                    await expect(section.getByRole('status')).toHaveText('Vocabulary cleared.')
                    await expect(section).toContainText('0 words saved.')
                    await expect(section.getByRole('checkbox').first()).toBeFocused()
                }
                await section.scrollIntoViewIfNeeded()
                await screenshot(options, info, 'test-options-' + variant.locale + '-' + variant.theme + '-' + String(variant.width) + '.png')
                if (variant.locale === 'zh-CN') {
                    await section.getByRole('button', { name: '重试', exact: true }).press('Enter')
                    await expect(section).toContainText('已收藏 0 个单词。')
                    await expect(section.getByRole('alert')).toHaveCount(0)
                }
                expect(await storedVocabulary(serviceWorker)).toEqual([])
                expect(server.requests).toHaveLength(0)
            } finally { await cleanupVocabulary(serviceWorker) }
        })
    }
})
