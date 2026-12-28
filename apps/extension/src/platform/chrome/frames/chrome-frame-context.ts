import type { MessageSenderInfo } from '../../../background/management-handler'

export interface FrameTarget { tabId: number; frameId: number; documentId: string }
export interface PageFrameContext {
    target: FrameTarget
    documents: readonly FrameTarget[]
    policyUrls: readonly string[]
}
export interface FrameNavigationApi {
    getAllFrames: (details: { tabId: number }) => Promise<unknown>
    getFrame: (details: FrameTarget) => Promise<unknown>
}
export interface FrameContextReader {
    resolveSender(sender: MessageSenderInfo, path?: string, signal?: AbortSignal): Promise<PageFrameContext | undefined>
    resolveTarget(target: { tabId: number; frameId: number; documentId?: string }, eventUrl?: string): Promise<PageFrameContext | undefined>
    descendants(target: FrameTarget): Promise<readonly FrameTarget[]>
}
interface FrameMetadata {
    frameId: number; documentId: string; parentFrameId: number; parentDocumentId?: string
    url: string; documentLifecycle: string; errorOccurred: boolean
}
export const MAX_FRAME_METADATA = 2048
export const MAX_FRAME_DEPTH = 32

const nonnegative = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0
export const isInheritedFrameUrl = (url: string): boolean => /^about:(?:blank|srcdoc)(?:#.*)?$/.test(url)

function httpUrl(url: string): URL | undefined {
    try { const parsed = new URL(url); return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined }
    catch { return undefined }
}

/** Synchronous classification preserves gesture APIs; current document/ancestry is proved separately. */
export function isTrustedContentSender(sender: MessageSenderInfo, extensionId: string): sender is MessageSenderInfo & { url: string; origin: string; frameId: number; documentId: string; tab: { id: number; windowId?: number | undefined } } {
    if (sender.id !== extensionId || !nonnegative(sender.tab?.id) || !nonnegative(sender.frameId) || !nonempty(sender.documentId)
        || typeof sender.url !== 'string' || typeof sender.origin !== 'string' || (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')) return false
    const origin = httpUrl(sender.origin)
    if (origin?.origin !== sender.origin) return false
    const url = httpUrl(sender.url)
    return url ? url.origin === sender.origin : isInheritedFrameUrl(sender.url)
}

function metadata(raw: unknown, queriedFrameId?: number): FrameMetadata | undefined {
    if (!raw || typeof raw !== 'object') return undefined
    const value = { frameId: queriedFrameId, ...raw } as Partial<FrameMetadata>
    if (!nonnegative(value.frameId) || !nonempty(value.documentId) || typeof value.parentFrameId !== 'number' || !Number.isInteger(value.parentFrameId) || value.parentFrameId < -1
        || typeof value.url !== 'string' || typeof value.errorOccurred !== 'boolean' || typeof value.documentLifecycle !== 'string'
        || (value.parentDocumentId !== undefined && !nonempty(value.parentDocumentId))) return undefined
    return value as FrameMetadata
}

function snapshot(raw: unknown): Map<number, FrameMetadata> | undefined {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FRAME_METADATA) return undefined
    const frames = new Map<number, FrameMetadata>()
    const documents = new Set<string>()
    for (const item of raw) {
        const frame = metadata(item)
        if (!frame || frames.has(frame.frameId) || documents.has(frame.documentId)) return undefined
        frames.set(frame.frameId, frame)
        documents.add(frame.documentId)
    }
    return frames
}

function contextFor(frames: Map<number, FrameMetadata>, target: FrameTarget): PageFrameContext | undefined {
    const chain: FrameMetadata[] = []
    let current = frames.get(target.frameId)
    if (current?.documentId !== target.documentId) return undefined
    while (current) {
        if (chain.length >= MAX_FRAME_DEPTH || chain.some(frame => frame.documentId === current?.documentId)
            || current.documentLifecycle !== 'active' || current.errorOccurred || (!httpUrl(current.url) && !isInheritedFrameUrl(current.url))) return undefined
        chain.push(current)
        if (current.frameId === 0) {
            if (current.parentFrameId !== -1 || current.parentDocumentId !== undefined) return undefined
            break
        }
        const parent = frames.get(current.parentFrameId)
        if (!parent || parent.documentId !== current.parentDocumentId) return undefined
        current = parent
    }
    if (chain.at(-1)?.frameId !== 0) return undefined
    chain.reverse()
    const policyUrls = chain.flatMap(frame => { const url = httpUrl(frame.url); return url ? [url.origin + url.pathname] : [] })
    if (policyUrls.length === 0) return undefined
    return { target, documents: chain.map(frame => ({ tabId: target.tabId, frameId: frame.frameId, documentId: frame.documentId })), policyUrls }
}

/**
 * Chrome answers from its own state: late on a busy computer, but always. There is no time limit, because a slow answer
 * must not look like a page that is gone; only the caller's signal ends the wait.
 */
async function unlessAborted<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    if (signal?.aborted) return undefined
    let onAbort: (() => void) | undefined
    try {
        return await Promise.race([
            operation().catch(() => undefined),
            new Promise<undefined>(resolve => {
                onAbort = () => { resolve(undefined) }
                signal?.addEventListener('abort', onAbort, { once: true })
            }),
        ])
    } finally {
        if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
}

export function createChromeFrameContext(api: FrameNavigationApi, extensionId: string): FrameContextReader {
    const resolve = async (target: { tabId: number; frameId: number; documentId?: string }, eventUrl?: string, signal?: AbortSignal): Promise<PageFrameContext | undefined> => {
        if (!nonnegative(target.tabId) || !nonnegative(target.frameId)) return undefined
        return unlessAborted(async () => {
            const frames = snapshot(await api.getAllFrames({ tabId: target.tabId }))
            if (!frames || signal?.aborted) return undefined
            const frame = frames.get(target.frameId)
            if (!frame || (target.documentId !== undefined && target.documentId !== frame.documentId) || (eventUrl !== undefined && eventUrl !== frame.url)) return undefined
            const exact = { tabId: target.tabId, frameId: frame.frameId, documentId: frame.documentId }
            const current = metadata(await api.getFrame(exact), exact.frameId)
            if (!current || signal?.aborted || current.documentId !== frame.documentId || current.frameId !== frame.frameId || current.url !== frame.url
                || current.parentFrameId !== frame.parentFrameId || current.parentDocumentId !== frame.parentDocumentId
                || current.documentLifecycle !== 'active' || current.errorOccurred) return undefined
            return contextFor(frames, exact)
        }, signal)
    }
    return {
        async resolveSender(sender, path, signal) {
            if (!isTrustedContentSender(sender, extensionId)) return undefined
            const context = await resolve({ tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId }, undefined, signal)
            if (!context || signal?.aborted) return undefined
            const effective = context.policyUrls.at(-1)
            if (!effective) return undefined
            if (new URL(effective).origin !== sender.origin) return undefined
            // Chrome owns the current path. A stale SPA hint never overwrites it.
            if (path !== undefined && httpUrl(sender.url) && path.length <= 4096 && path.startsWith('/') && !/[?#\\\p{Cc}]/u.test(path)
                && path === new URL(effective).pathname) context.policyUrls = [...context.policyUrls.slice(0, -1), sender.origin + path]
            return context
        },
        resolveTarget: (target, eventUrl) => resolve(target, eventUrl),
        async descendants(target) {
            return await unlessAborted(async () => {
                const frames = snapshot(await api.getAllFrames({ tabId: target.tabId }))
                if (!frames || frames.get(target.frameId)?.documentId !== target.documentId) return []
                return [...frames.values()].flatMap(frame => {
                    if (frame.documentId === target.documentId) return []
                    const context = contextFor(frames, { tabId: target.tabId, frameId: frame.frameId, documentId: frame.documentId })
                    return context?.documents.some(document => document.documentId === target.documentId) ? [context.target] : []
                })
            }) ?? []
        },
    }
}
