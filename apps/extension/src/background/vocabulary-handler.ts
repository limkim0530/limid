import { VOCABULARY_QUICK_REQUEST_TYPES, VOCABULARY_REVISION_KEY, vocabularyRequestSchema, type VocabularyResponse } from '@limid/contracts'
import { toPublicError } from '@limid/core'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { VocabularyRepository } from '../platform/chrome/storage/indexeddb-vocabulary-repository'
import { isExtensionPage, isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import type { SessionArea } from './workbench-handler'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'
import { requireFrameContext } from './frame-source'
import { createVocabularyMatching, vocabularySourceLanguage } from './vocabulary-language'

/**
 * Who may do what, decided by the sender only: extension pages get base
 * requests, with import restricted to Options and review to the Side Panel. Web
 * content scripts may only collect, look up, forget and find saved words in
 * their own text; anything else is not answered.
 */
export function vocabularySenderKind(sender: MessageSenderInfo, extensionId: string): 'page' | 'content' | undefined {
    if (sender.id !== extensionId) return undefined
    if (isExtensionPage(sender, extensionId, 'sidepanel.html') || isExtensionPage(sender, extensionId, 'options.html')) return 'page'
    if (isWebPageContentScript(sender, extensionId)) return 'content'
    return undefined
}

/** An opaque, unique change notification; never a data version or a write result. */
export async function bumpVocabularyRevision(session: Pick<SessionArea, 'set'>, createRevision: () => string = () => crypto.randomUUID()): Promise<void> {
    await session.set({ [VOCABULARY_REVISION_KEY]: createRevision() })
}

/** Both outlets are attempted even if the token/session or Quick broadcast fails. Callers isolate this from committed writes. */
export async function notifyVocabularyChanged(session: Pick<SessionArea, 'set'>, onChanged?: () => void | Promise<void>, createRevision?: () => string): Promise<void> {
    let failed = false
    try { await bumpVocabularyRevision(session, createRevision) } catch { failed = true }
    try { await onChanged?.() } catch { failed = true }
    if (failed) throw new Error('Vocabulary change notification failed')
}

export function createVocabularyHandler(deps: {
    extensionId: string
    frames: FrameContextReader
    repository: VocabularyRepository
    settings: Pick<SettingsRepository, 'load'>
    session: SessionArea
    createRevision?: () => string
    /** Independent of session storage, e.g. push `vocabulary.changed` to connected Quick UI cards. */
    onChanged?: () => void | Promise<void>
}) {
    const failure = (error: unknown): VocabularyResponse => ({ version: 1, type: 'error', payload: { error: toPublicError(error) } })
    const quickTypes: readonly string[] = VOCABULARY_QUICK_REQUEST_TYPES
    const matchWords = createVocabularyMatching(() => deps.repository.words())
    return (raw: unknown, sender: MessageSenderInfo): Promise<VocabularyResponse> | undefined => {
        const kind = vocabularySenderKind(sender, deps.extensionId)
        if (!kind) return undefined
        const parsed = vocabularyRequestSchema.safeParse(raw)
        if (!parsed.success) return undefined
        const request = parsed.data
        if (kind === 'content' && !quickTypes.includes(request.type)) return undefined
        // Extension pages have no page text to mark.
        if (request.type === 'vocabulary.match' && kind !== 'content') return undefined
        // Backup import is Options-only; the Side Panel gets no answer for it.
        if (request.type === 'vocabulary.import' && !isExtensionPage(sender, deps.extensionId, 'options.html')) return undefined
        if ((request.type === 'vocabulary.sample' || request.type === 'vocabulary.review' || request.type === 'vocabulary.generation.words') && !isExtensionPage(sender, deps.extensionId, 'sidepanel.html')) return undefined
        const changed = () => notifyVocabularyChanged(deps.session, deps.onChanged, deps.createRevision)
        const settle = async <T extends { term: string; sourceLanguage: string }>(entries: readonly T[]): Promise<T[]> => {
            if (entries.every(entry => entry.sourceLanguage !== 'auto')) return [...entries]
            const { autoTargets } = (await deps.settings.load()).translation
            return entries.map(entry => ({ ...entry, sourceLanguage: vocabularySourceLanguage(entry.term, entry.sourceLanguage, autoTargets) }))
        }
        const run = async (): Promise<VocabularyResponse> => {
            if (kind === 'content') await requireFrameContext(deps.frames, sender)
            switch (request.type) {
                case 'vocabulary.collect': {
                    const [entry = request.payload] = await settle([request.payload])
                    const result = await deps.repository.collect(entry)
                    await changed().catch(() => undefined)
                    return { version: 1, type: 'vocabulary.item', payload: result }
                }
                case 'vocabulary.lookup': {
                    const [entry = request.payload] = await settle([request.payload])
                    const item = await deps.repository.lookup(entry.term, entry.sourceLanguage)
                    return { version: 1, type: 'vocabulary.lookup', payload: item ? { item } : {} }
                }
                case 'vocabulary.forget': {
                    const deleted = await deps.repository.forget(request.id)
                    if (deleted) await changed().catch(() => undefined)
                    return { version: 1, type: 'ok' }
                }
                case 'vocabulary.match': {
                    const { vocabulary, translation } = await deps.settings.load()
                    const { texts } = request.payload
                    // Off is an empty answer, not an error: an open page may ask before it learns about the change.
                    const payload = vocabulary.highlight ? await matchWords(texts, translation.autoTargets) : { matches: texts.map((): number[] => []) }
                    return { version: 1, type: 'vocabulary.matched', payload }
                }
                case 'vocabulary.list':
                    return { version: 1, type: 'vocabulary.page', payload: await deps.repository.list(request.payload) }
                case 'vocabulary.stats':
                    return { version: 1, type: 'vocabulary.stats', payload: { count: await deps.repository.count() } }
                case 'vocabulary.sample':
                    return { version: 1, type: 'vocabulary.page', payload: { items: await deps.repository.sample(), truncated: false } }
                case 'vocabulary.generation.words':
                    return { version: 1, type: 'vocabulary.generation.words', payload: { items: await deps.repository.generationWords() } }
                case 'vocabulary.review': {
                    const item = await deps.repository.review(request.id)
                    // A notification failure cannot undo the committed increment. Do not invite a duplicate retry.
                    if (item) await changed().catch(() => undefined)
                    return { version: 1, type: 'vocabulary.reviewed', payload: item ? { item } : {} }
                }
                case 'vocabulary.clear': {
                    const cleared = await deps.repository.clear()
                    if (cleared) await changed().catch(() => undefined)
                    return { version: 1, type: 'ok' }
                }
                case 'vocabulary.import': {
                    const result = await deps.repository.importMany(await settle(request.payload.items))
                    if (result.added + result.updated > 0) await changed().catch(() => undefined)
                    return { version: 1, type: 'vocabulary.imported', payload: result }
                }
            }
        }
        return run().catch(failure)
    }
}
