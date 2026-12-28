import { createTranslationRuntime } from '../background/translation-runtime'

import { DEFAULT_SETTINGS, defaultActions, defaultAppearanceSettings, defaultHistorySettings, defaultOcrSettings, defaultQuickCardSettings, defaultRenderingSettings, defaultSelectionSettings, defaultSitesSettings, defaultSpeechSettings, defaultVocabularySettings, HISTORY_MAX_ITEMS, HISTORY_SCAN_LIMIT, historyItemV1Schema, settingsSchema, VOCABULARY_REVIEW_SIZE, type HistoryImportResult, type HistoryItemV1, type HistoryListQuery, type NewHistoryEntry, type NewVocabularyEntry, type RemoteCatalogSnapshot, type Settings, type TranslationWorkerMessageV1, type VocabularyImportResult, type VocabularyItemV1, type VocabularyListQuery } from '@limid/contracts'
import { isCollectableTerm, normalizeTerm, TranslationError } from '@limid/core'
import { historyRetentionBudget, mergeHistoryDecision } from '@limid/core/history'
import type { SettingsRepository, StorageAreaLike } from '../platform/chrome/storage/chrome-settings-repository'
import type { HistoryRepository } from '../platform/chrome/storage/indexeddb-history-repository'
import type { VocabularyRepository } from '../platform/chrome/storage/indexeddb-vocabulary-repository'
import { addVocabularyGenerationWord, type VocabularyGenerationCandidate } from '@limid/core/vocabulary-generation'
import type { TranslationPortLike } from '../background/translation-port-handler'
import { vocabularyKey } from './vocabulary-key'

/** In-memory history with the same upsert, prune and paging semantics as the IndexedDB repository. */
export function memoryHistory(): HistoryRepository & { items: HistoryItemV1[]; failWith: Error | undefined } {
    const keys = new Map<string, string>()
    let counter = 0
    let clock = 1000
    let tail: Promise<unknown> = Promise.resolve()
    const byRecency = (a: HistoryItemV1, b: HistoryItemV1) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    const logicalKey = (item: NewHistoryEntry) => JSON.stringify([item.actionId, item.sourceLanguage, item.targetLanguage, item.text,
        ...(item.contextualLookup ? [['contextual-lookup', item.contextualLookup.start, item.contextualLookup.end]] : []),
        ...(item.wordLookup === 'details' ? [['word-lookup', 'details']] : [])])
    const keyFor = (item: NewHistoryEntry) => {
        const key = logicalKey(item)
        let value = keys.get(key)
        if (!value) {
            value = fake.items.find((row) => logicalKey(row) === key)?.dedupeKey ?? (++counter).toString(16).padStart(64, '0')
            keys.set(key, value)
        }
        return value
    }
    const publicItem = (item: HistoryItemV1) => historyItemV1Schema.parse(item)
    const prune = (rows: HistoryItemV1[], maxItems: number, keep?: string) => {
        const { ordinaryBudget } = historyRetentionBudget(maxItems, rows.filter((row) => row.favorite).length)
        let excess = rows.filter((row) => !row.favorite).length - ordinaryBudget
        const removed = new Set<string>()
        for (const row of [...rows].sort(byRecency).reverse()) {
            if (excess <= 0) break
            if (row.favorite || row.id === keep) continue
            removed.add(row.id)
            excess -= 1
        }
        return { rows: rows.filter((row) => !removed.has(row.id)).sort(byRecency), pruned: removed.size }
    }
    const unusedId = (rows: HistoryItemV1[], preferred?: string) => {
        if (preferred !== undefined && !rows.some((row) => row.id === preferred)) return preferred
        for (let attempt = 0; attempt < 8; attempt++) {
            const id = `h${++counter}`
            if (!rows.some((row) => row.id === id)) return id
        }
        throw new Error('Could not allocate a history id')
    }
    const run = <T>(operation: () => T | Promise<T>): Promise<T> => {
        const result = tail.then(() => {
            if (fake.failWith) throw fake.failWith
            return operation()
        }).catch((cause: unknown) => {
            throw cause instanceof TranslationError ? cause : new TranslationError('STORAGE_FAILED', 'History operation failed.', { reason: 'history-failed', cause })
        })
        tail = result.then(() => undefined, () => undefined)
        return result
    }
    const fake = {
        items: [] as HistoryItemV1[],
        failWith: undefined as Error | undefined,
        record(entry: NewHistoryEntry, options: { maxItems: number }) {
            return run(() => {
                const dedupeKey = keyFor(entry)
                const existing = fake.items.find((row) => logicalKey(row) === logicalKey(entry))
                const { ordinaryBudget } = historyRetentionBudget(options.maxItems, fake.items.filter((row) => row.favorite).length)
                if (!existing?.favorite && ordinaryBudget === 0) throw new TranslationError('STORAGE_FAILED', 'History retention is filled by starred entries.', { reason: 'history-capacity', retryable: false })
                const timestamp = ++clock
                const item = publicItem({ ...entry, schemaVersion: 1, id: existing?.id ?? unusedId(fake.items), dedupeKey, createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp, favorite: existing ? existing.favorite : false })
                const rows = existing ? fake.items.map((row) => row.id === existing.id ? item : row) : [...fake.items, item]
                fake.items = prune(rows, options.maxItems, item.id).rows
                return item
            })
        },
        importMany(items: HistoryItemV1[], options: { maxItems: number }) {
            return run(() => {
                const inputs = items.map((item) => historyItemV1Schema.parse(item))
                let rows = [...fake.items]
                let stars = rows.filter((row) => row.favorite).length
                const result: HistoryImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0, pruned: 0 }
                for (const item of inputs) {
                    const dedupeKey = keyFor(item)
                    const existing = rows.find((row) => logicalKey(row) === logicalKey(item))
                    if (existing) {
                        const decision = mergeHistoryDecision(existing, item)
                        if (!decision.changed) {
                            result.skipped += 1
                            continue
                        }
                        const next = publicItem(decision.source === 'incoming'
                            ? { ...item, id: existing.id, dedupeKey, createdAt: Math.min(existing.createdAt, item.createdAt), favorite: decision.favorite }
                            : { ...existing, favorite: decision.favorite })
                        rows = rows.map((row) => row.id === existing.id ? next : row)
                        if (decision.favorite && !existing.favorite) stars += 1
                        result.updated += 1
                        continue
                    }
                    if ((item.favorite && stars >= HISTORY_MAX_ITEMS) || (!item.favorite && historyRetentionBudget(options.maxItems, stars).ordinaryBudget === 0)) {
                        result.overflow += 1
                        continue
                    }
                    rows.push(publicItem({ ...item, id: unusedId(rows, item.id), dedupeKey }))
                    if (item.favorite) stars += 1
                    result.added += 1
                }
                const retained = prune(rows, options.maxItems)
                fake.items = retained.rows
                result.pruned = retained.pruned
                return result
            })
        },
        list(query: HistoryListQuery) {
            return run(() => {
                const needle = (query.query ?? '').trim().toLowerCase()
                const after = [...fake.items].sort(byRecency).filter((row) => (query.filter !== 'favorites' || row.favorite)
                    && (!query.cursor || row.updatedAt < query.cursor.updatedAt || (row.updatedAt === query.cursor.updatedAt && row.id < query.cursor.id)))
                const items: HistoryItemV1[] = []
                let scanned = 0
                let last: HistoryItemV1 | undefined
                for (const row of after) {
                    const full = items.length >= query.limit
                    const exhausted = needle !== '' && scanned >= HISTORY_SCAN_LIMIT
                    if (full || exhausted) return { items, truncated: exhausted && !full, ...(last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) }
                    scanned += 1
                    last = row
                    if (!needle || [row.text, row.result, row.actionName].some((value) => value.toLowerCase().includes(needle))) items.push(publicItem(row))
                }
                return { items, truncated: false }
            })
        },
        stats() {
            return run(() => ({ count: fake.items.length, favoriteCount: fake.items.filter((row) => row.favorite).length }))
        },
        async count() { return (await fake.stats()).count },
        setFavorite(id: string, favorite: boolean) {
            return run(() => {
                const item = fake.items.find((row) => row.id === id)
                if (!item) return { changed: false }
                if ((item.favorite) === favorite) return { item: publicItem(item), changed: false }
                const next = publicItem({ ...item, favorite })
                fake.items = fake.items.map((row) => row.id === id ? next : row)
                return { item: next, changed: true }
            })
        },
        remove(id: string) {
            return run(() => {
                const changed = fake.items.some((row) => row.id === id)
                fake.items = fake.items.filter((row) => row.id !== id)
                return changed
            })
        },
        clear() {
            return run(() => {
                const changed = fake.items.length > 0
                fake.items = []
                return changed
            })
        },
    }
    return fake
}

/** In-memory vocabulary with the same idempotent collect, touch and paging semantics as the IndexedDB repository. */
export function memoryVocabulary(options: { maxItems?: number } = {}): VocabularyRepository & { items: VocabularyItemV1[]; failWith: Error | undefined } {
    let counter = 0
    let clock = 5_000
    const maxItems = options.maxItems ?? 10_000
    const byRecency = (a: VocabularyItemV1, b: VocabularyItemV1): number => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    const keyOf = (term: string, sourceLanguage: string): string => vocabularyKey(normalizeTerm(term), sourceLanguage)
    const fake = {
        items: [] as VocabularyItemV1[],
        failWith: undefined as Error | undefined,
        guard(): Promise<void> {
            return fake.failWith ? Promise.reject(fake.failWith) : Promise.resolve()
        },
        async collect(entry: NewVocabularyEntry) {
            await fake.guard()
            if (!isCollectableTerm(entry.term)) throw new TranslationError('CONFIG_INVALID', 'Only words and short phrases can be saved.')
            const dedupeKey = keyOf(entry.term, entry.sourceLanguage)
            const existing = fake.items.find((item) => item.dedupeKey === dedupeKey)
            if (!existing && fake.items.length >= maxItems) throw new TranslationError('STORAGE_FAILED', 'The vocabulary is full.', { retryable: false })
            const timestamp = ++clock
            const item: VocabularyItemV1 = {
                schemaVersion: 1, id: existing?.id ?? 'v' + String(++counter), dedupeKey, term: normalizeTerm(entry.term), description: entry.description,
                sourceLanguage: entry.sourceLanguage, targetLanguage: entry.targetLanguage, createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp, reviewCount: existing?.reviewCount ?? 0,
            }
            fake.items = (existing ? fake.items.map((candidate) => (candidate.id === item.id ? item : candidate)) : [...fake.items, item]).sort(byRecency)
            return { item, created: existing === undefined }
        },
        async lookup(term: string, sourceLanguage: string) {
            await fake.guard()
            return isCollectableTerm(term) ? fake.items.find((item) => item.dedupeKey === keyOf(term, sourceLanguage)) : undefined
        },
        async touch(term: string, sourceLanguage: string) {
            await fake.guard()
            const existing = await fake.lookup(term, sourceLanguage)
            if (!existing) return undefined
            const item: VocabularyItemV1 = { ...existing, reviewCount: existing.reviewCount + 1, updatedAt: ++clock }
            fake.items = fake.items.map((candidate) => (candidate.id === item.id ? item : candidate)).sort(byRecency)
            return item
        },
        async sample() {
            await fake.guard()
            return fake.items.slice(0, VOCABULARY_REVIEW_SIZE)
        },
        async generationWords() {
            await fake.guard()
            const top: VocabularyGenerationCandidate[] = []
            for (const item of fake.items) addVocabularyGenerationWord(top, item)
            return top.map(({ id, term, sourceLanguage, reviewCount }) => ({ id, term, sourceLanguage, reviewCount }))
        },
        async review(id: string) {
            await fake.guard()
            const existing = fake.items.find((item) => item.id === id)
            if (!existing) return undefined
            const item: VocabularyItemV1 = { ...existing, reviewCount: existing.reviewCount + 1, updatedAt: ++clock }
            fake.items = fake.items.map((candidate) => candidate.id === id ? item : candidate).sort(byRecency)
            return item
        },
        async importMany(items: VocabularyItemV1[]): Promise<VocabularyImportResult> {
            await fake.guard()
            const result: VocabularyImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0 }
            for (const item of items) {
                if (!isCollectableTerm(item.term)) {
                    result.skipped += 1
                    continue
                }
                const term = normalizeTerm(item.term)
                const dedupeKey = keyOf(term, item.sourceLanguage)
                const existing = fake.items.find((candidate) => candidate.dedupeKey === dedupeKey)
                if (existing) {
                    if (item.updatedAt <= existing.updatedAt) {
                        result.skipped += 1
                        continue
                    }
                    const next: VocabularyItemV1 = { ...item, id: existing.id, dedupeKey, term, createdAt: Math.min(existing.createdAt, item.createdAt), reviewCount: Math.max(existing.reviewCount, item.reviewCount) }
                    fake.items = fake.items.map((candidate) => (candidate.id === next.id ? next : candidate)).sort(byRecency)
                    result.updated += 1
                    continue
                }
                if (fake.items.length >= maxItems) {
                    result.overflow += 1
                    continue
                }
                const id = fake.items.some((candidate) => candidate.id === item.id) ? 'v' + String(++counter) : item.id
                fake.items = [...fake.items, { ...item, id, dedupeKey, term }].sort(byRecency)
                result.added += 1
            }
            return result
        },
        async list(query: VocabularyListQuery) {
            await fake.guard()
            const needle = (query.query ?? '').trim().toLowerCase()
            const cursor = query.cursor
            const after = [...fake.items].sort(byRecency).filter((item) => !cursor || item.updatedAt < cursor.updatedAt || (item.updatedAt === cursor.updatedAt && item.id < cursor.id))
            const filtered = needle ? after.filter((item) => [item.term, item.description].some((value) => value.toLowerCase().includes(needle))) : after
            const items = filtered.slice(0, query.limit)
            const last = items.at(-1)
            return { items, truncated: false, ...(filtered.length > query.limit && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) }
        },
        async count(): Promise<number> {
            await fake.guard()
            return fake.items.length
        },
        async words() {
            await fake.guard()
            return fake.items.map(({ term, sourceLanguage }) => ({ term, sourceLanguage }))
        },
        async forget(id: string): Promise<boolean> {
            await fake.guard()
            const changed = fake.items.some((item) => item.id === id)
            fake.items = fake.items.filter((item) => item.id !== id)
            return changed
        },
        async clear(): Promise<boolean> {
            await fake.guard()
            const changed = fake.items.length > 0
            fake.items = []
            return changed
        },
    }
    return fake
}

export function sseFrames(deltas: string[], options: { finish?: boolean; done?: boolean; usage?: boolean } = {}): Uint8Array[] {
    const encoder = new TextEncoder()
    const frames = deltas.map((text) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`
    )
    if (options.finish ?? true) {
        frames.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
    }
    if (options.usage) {
        frames.push(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\n`)
    }
    if (options.done ?? true) {
        frames.push('data: [DONE]\n\n')
    }
    return frames.map((f) => encoder.encode(f))
}

export function streamResponse(chunks: Uint8Array[], options: { delayMs?: number; signal?: AbortSignal | undefined } = {}): Response {
    let index = 0
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            options.signal?.addEventListener('abort', () => {
                try {
                    controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
                } catch {
                    /* closed */
                }
            })
        },
        async pull(controller) {
            if (index >= chunks.length) {
                controller.close()
                return
            }
            if (options.delayMs) {
                await new Promise((r) => setTimeout(r, options.delayMs))
            }
            const next = chunks[index]
            index += 1
            if (next) {
                controller.enqueue(next)
            }
        },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

export class FakePort implements TranslationPortLike {
    name: string
    posted: TranslationWorkerMessageV1[] = []
    private messageListeners: ((message: unknown) => void)[] = []
    private disconnectListeners: (() => void)[] = []
    closed = false

    constructor(name = 'translation.v1') {
        this.name = name
    }

    postMessage(message: TranslationWorkerMessageV1): void {
        if (this.closed) {
            throw new Error('Attempting to use a disconnected port object')
        }
        this.posted.push(message)
    }

    onMessage = {
        addListener: (callback: (message: unknown) => void) => {
            this.messageListeners.push(callback)
        },
    }

    onDisconnect = {
        addListener: (callback: () => void) => {
            this.disconnectListeners.push(callback)
        },
    }

    /** Simulate a message from the client. */
    receive(message: unknown): void {
        for (const listener of this.messageListeners) {
            listener(message)
        }
    }

    disconnect(): void {
        this.closed = true
        for (const listener of this.disconnectListeners) {
            listener()
        }
    }

    /** Resolve when a terminal message for requestId has been posted. */
    async waitForTerminal(requestId: string, timeoutMs = 2_000): Promise<TranslationWorkerMessageV1> {
        const start = Date.now()
        for (;;) {
            const terminal = this.posted.find(
                (m) => m.requestId === requestId && (m.type === 'translation.completed' || m.type === 'translation.failed' || m.type === 'translation.cancelled')
            )
            if (terminal) {
                return terminal
            }
            if (Date.now() - start > timeoutMs) {
                throw new Error(`No terminal message for ${requestId}: ${JSON.stringify(this.posted)}`)
            }
            await new Promise((r) => setTimeout(r, 2))
        }
    }
}

export function memorySettings(settings: Settings): SettingsRepository {
    let current = settingsSchema.parse(settings)
    const listeners = new Set<(s: Settings, previous: Settings | undefined) => void>()
    return {
        load: () => Promise.resolve(structuredClone(current)),
        save: (next) => {
            const previous = current
            current = structuredClone(next)
            for (const l of listeners) {
                l(structuredClone(current), structuredClone(previous))
            }
            return Promise.resolve()
        },
        reset: () => {
            const previous = current
            current = settingsSchema.parse(DEFAULT_SETTINGS)
            for (const l of listeners) {
                l(structuredClone(current), structuredClone(previous))
            }
            return Promise.resolve()
        },
        subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
    }
}

export function fakeStorageArea(initial: Record<string, unknown> = {}): StorageAreaLike & { data: Record<string, unknown> } {
    const data = { ...initial }
    const listeners = new Set<(changes: Record<string, { newValue?: unknown; oldValue?: unknown }>) => void>()
    return {
        data,
        get: (key) => Promise.resolve(key in data ? { [key]: structuredClone(data[key]) } : {}),
        set: (items) => {
            const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {}
            for (const [key, value] of Object.entries(items)) {
                changes[key] = { oldValue: data[key], newValue: structuredClone(value) }
                data[key] = structuredClone(value)
            }
            for (const l of listeners) {
                l(changes)
            }
            return Promise.resolve()
        },
        remove: (key) => {
            if (!(key in data)) return Promise.resolve()
            const changes = { [key]: { oldValue: data[key] } }
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete data[key]
            for (const l of listeners) {
                l(changes)
            }
            return Promise.resolve()
        },
        onChanged: {
            addListener: (cb) => listeners.add(cb),
            removeListener: (cb) => listeners.delete(cb),
        },
    }
}

/** Stored shape (schemaVersion 2). `memorySettings` copies on entry; tests that mutate it directly must `structuredClone` first. */
export const TEST_SETTINGS: Settings = {
    schemaVersion: 3,
    revision: 0,
    defaultProviderId: 'p1',
    providers: [
        {
            id: 'p1',
            name: 'Test Provider',
            protocol: 'openai-chat',
            dialect: 'standard',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-test-secret',
            defaultModelId: 'gpt-4o-mini',
            models: [{ id: 'gpt-4o-mini', generationPreferences: { reasoning: { mode: 'provider-default' } } }],
        },
    ],
    actions: defaultActions(),
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
    history: defaultHistorySettings(),
    speech: defaultSpeechSettings(),
    rendering: defaultRenderingSettings(),
    vocabulary: defaultVocabularySettings(),
    sites: defaultSitesSettings(),
    appearance: defaultAppearanceSettings(),
    selection: defaultSelectionSettings(),
    quickCard: defaultQuickCardSettings(),
    ocr: defaultOcrSettings(),
}

/** A packaged catalog with only the models these tests use, older than `TEST_CATALOG`. */
export const TEST_PACKAGED_CATALOG: RemoteCatalogSnapshot = {
    source: 'models.dev',
    fetchedAt: '2026-09-09T08:00:00.000Z',
    catalog: {
        schemaVersion: 1,
        catalogVersion: '2026-09-09',
        publishedAt: '2026-09-09T08:00:00.000Z',
        entries: [
            ...['gpt-4o-mini', 'gpt-4o', 'gpt-4.1'].map((modelPattern) => ({
                schemaVersion: 1 as const, modelPattern, protocol: 'openai-chat' as const, reasoning: { kind: 'unsupported' as const },
                temperature: { supported: true as const, min: 0, max: 2, defaultValue: 1 }, maxOutputTokens: { min: 1, max: 16_384 }, parameterStyle: 'none' as const, imageInput: true,
            })),
            ...['o3-mini', 'o4-mini'].map((modelPattern) => ({
                schemaVersion: 1 as const, modelPattern, protocol: 'openai-chat' as const, reasoning: { kind: 'effort' as const, values: ['low', 'medium', 'high'], defaultValue: 'medium', canDisable: false },
                temperature: { supported: false as const }, maxOutputTokens: { min: 1, max: 100_000 }, parameterStyle: 'openai.reasoning-effort' as const, imageInput: modelPattern === 'o4-mini',
            })),
            {
                schemaVersion: 1, modelPattern: 'gpt-5.1', protocol: 'openai-responses', reasoning: { kind: 'effort', values: ['none', 'low', 'medium', 'high'], defaultValue: 'medium', canDisable: true },
                temperature: { supported: true, min: 0, max: 2, defaultValue: 1 }, maxOutputTokens: { min: 1, max: 128_000 },
                constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }], parameterStyle: 'openai-responses.reasoning-effort', imageInput: true,
            },
            {
                schemaVersion: 1, modelPattern: 'claude-opus-5', protocol: 'anthropic-messages', reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], defaultValue: 'high', canDisable: true },
                temperature: { supported: false }, maxOutputTokens: { min: 1, max: 128_000 }, parameterStyle: 'anthropic.adaptive-effort', imageInput: true,
            },
            ...['gemini-3.8-flash', 'gemini-3.5-flash-lite'].map((modelPattern) => ({
                schemaVersion: 1 as const, modelPattern, protocol: 'gemini-generate-content' as const, reasoning: { kind: 'effort' as const, values: ['low', 'medium', 'high'], canDisable: false },
                temperature: { supported: false as const }, maxOutputTokens: { min: 1, max: 65_536 }, parameterStyle: 'gemini.thinking-level' as const, imageInput: true,
            })),
        ],
    },
}

/** What the worker reads when the user never refreshed. */
export const packagedCatalogs = () => Promise.resolve({ packaged: TEST_PACKAGED_CATALOG })

/** A small refreshed catalog with one effort model and one toggle model the packaged one lacks. */
export const TEST_CATALOG: RemoteCatalogSnapshot = {
    source: 'models.dev',
    fetchedAt: '2026-09-19T08:00:00.000Z',
    etag: '"etag-1"',
    catalog: {
        schemaVersion: 1,
        catalogVersion: '2026-09-19',
        publishedAt: '2026-09-19T08:00:00.000Z',
        entries: [
            {
                schemaVersion: 1, modelPattern: 'glm-5.3', protocol: 'openai-chat',
                reasoning: { kind: 'effort', values: ['low', 'high', 'max'], defaultValue: 'high', canDisable: false },
                temperature: { supported: true, min: 0, max: 2, defaultValue: 1 }, maxOutputTokens: { min: 1, max: 131_072 }, parameterStyle: 'openai.reasoning-effort', imageInput: false,
            },
            {
                schemaVersion: 1, modelPattern: 'kimi-k2.6', protocol: 'openai-chat',
                reasoning: { kind: 'toggle', canDisable: true },
                temperature: { supported: true, min: 0, max: 2, defaultValue: 1 }, maxOutputTokens: { min: 1, max: 262_144 }, parameterStyle: 'compat.thinking-type',
            },
        ],
    },
}

/** Real pure runtime with an explicitly unavailable native detector for tests that use fixed targets. */
export const TEST_TRANSLATION_RUNTIME = createTranslationRuntime(async () => ({}))
