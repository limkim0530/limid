import { TranslationError } from '@limid/core'
import type { FetchLike } from '@limid/provider-clients'

/**
 * One folder on a WebDAV server: GET, PUT and MKCOL only, no browser cookies,
 * no redirects. No server is treated specially: when it does not accept its
 * ETag back, the content decides.
 */
export interface CloudFile {
    text: string
    /** As the server sent it. */
    etag?: string
}
/** `current` is what the file holds instead when another device wrote in between. */
export type WriteResult = { written: true; etag?: string } | { written: false; current: CloudFile | undefined }

export interface WebdavFolder {
    /** Creates the folder unless it is there. */
    prepare(): Promise<void>
    read(name: string): Promise<CloudFile | undefined>
    /** Transfers nothing while the file still has this ETag. */
    readUnless(etag: string, name: string): Promise<CloudFile | undefined | 'unchanged'>
    /** Replaces the file only while it still is `previous`. */
    write(name: string, text: string, previous: CloudFile | undefined): Promise<WriteResult>
}

export interface WebdavFolderOptions {
    fetch: FetchLike
    /** Normalised address without a trailing slash; the folder is created below it. */
    url: string
    username: string
    password: string
    maxBytes: number
}

export const SYNC_FOLDER = 'limid'
/** Longest wait without receiving anything. */
export const WEBDAV_IDLE_TIMEOUT_MS = 60_000
/** Uploads show no progress, so their limit grows with the size, down to a slow 50 KB per second. */
const UPLOAD_BYTES_PER_MS = 50
/** Some servers lock a file while another device uploads it. */
const LOCKED_WAITS_MS = [1000, 2000, 4000]

const etagOf = (response: Response): { etag?: string } => {
    const etag = response.headers.get('etag')
    return etag === null ? {} : { etag }
}
/**
 * The file's own ETag, which an upload has to name. A proxy that compresses the
 * download marks it as weak (nginx) or adds a suffix (Apache). A wrong guess is
 * refused by the server, and the content decides.
 */
const uploadEtag = (etag: string): string => etag.replace(/^W\//, '').replace(/-gzip"$/, '"')
const wait = (milliseconds: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, milliseconds) })
const tooLarge = (): TranslationError => new TranslationError('CONFIG_INVALID', 'The file is too large to sync.', { reason: 'sync-too-large' })
const notWebdav = (status?: number): TranslationError =>
    new TranslationError('CONFIG_INVALID', 'This address does not accept WebDAV requests.', { reason: 'sync-not-webdav', ...(status === undefined ? {} : { status }) })

function refused(response: Response): TranslationError {
    const { status } = response
    if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) return new TranslationError('CONFIG_INVALID', 'The server redirects to another address.', { reason: 'sync-redirect' })
    if (status === 401 || status === 403) return new TranslationError('AUTH_INVALID', 'The server refused the user name, the password or access to this address.', { reason: 'sync-auth', status })
    if (status === 423 || status === 429) return new TranslationError('RATE_LIMITED', 'The server is busy. Try again later.', { reason: 'sync-busy', status })
    if (status === 413 || status === 507) return new TranslationError('PROVIDER_UNAVAILABLE', 'The server has no room for this file.', { reason: 'sync-full', status, retryable: false })
    if (status >= 500 && status !== 501) return new TranslationError('PROVIDER_UNAVAILABLE', 'The server could not complete the request.', { reason: 'sync-server', status })
    return notWebdav(status)
}

export function createWebdavFolder({ fetch, url, username, password, maxBytes }: WebdavFolderOptions): WebdavFolder {
    const folder = `${url.replace(/\/+$/, '')}/${SYNC_FOLDER}/`
    const authorization = username === '' && password === '' ? undefined : `Basic ${btoa(Array.from(new TextEncoder().encode(`${username}:${password}`), (byte) => String.fromCharCode(byte)).join(''))}`

    /** `use` reads the response while the time limit is still running. */
    const request = async <T>(method: string, name: string, use: (response: Response, received: () => void) => T | Promise<T>, headers: Record<string, string> = {}, body?: Uint8Array<ArrayBuffer>): Promise<T> => {
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const limit = (milliseconds: number): void => {
            clearTimeout(timer)
            timer = setTimeout(() => controller.abort(), milliseconds)
        }
        limit(WEBDAV_IDLE_TIMEOUT_MS + (body?.byteLength ?? 0) / UPLOAD_BYTES_PER_MS)
        try {
            const response = await fetch(folder + name, {
                method, headers: { ...(authorization === undefined ? {} : { Authorization: authorization }), ...headers }, ...(body === undefined ? {} : { body }),
                credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: controller.signal,
            })
            try {
                return await use(response, () => limit(WEBDAV_IDLE_TIMEOUT_MS))
            } finally {
                // Unread bodies would keep the connection busy; a fully read one is already closed.
                if (response.body?.locked === false) void response.body.cancel().catch(() => undefined)
            }
        } catch (cause) {
            if (cause instanceof TranslationError) throw cause
            if (controller.signal.aborted) throw new TranslationError('REQUEST_TIMEOUT', 'The server did not answer in time.', { reason: 'sync-timeout', cause })
            throw new TranslationError('NETWORK_FAILED', 'Could not reach the server.', { reason: 'sync-offline', cause })
        } finally {
            clearTimeout(timer)
        }
    }

    const prepare = (): Promise<void> => request('MKCOL', '', (response) => {
        // 405: there already is something at this address.
        if (!response.ok && response.status !== 405) throw response.status === 409 ? new TranslationError('CONFIG_INVALID', 'The folder in this address does not exist.', { reason: 'sync-no-folder' }) : refused(response)
    })

    const get = (name: string, etag?: string): Promise<CloudFile | undefined | 'unchanged'> => request('GET', name, async (response, received) => {
        if (etag !== undefined && response.status === 304) return 'unchanged'
        // 409: some servers answer so when the folder is missing as well.
        if (response.status === 404 || response.status === 409 || response.status === 410) return undefined
        if (!response.ok) throw refused(response)
        const decoder = new TextDecoder(), reader = response.body?.getReader()
        let text = '', bytes = 0
        for (;;) {
            const part = await reader?.read()
            if (!part || part.done) break
            received()
            bytes += part.value.byteLength
            if (bytes > maxBytes) {
                void reader?.cancel().catch(() => undefined)
                throw tooLarge()
            }
            text += decoder.decode(part.value, { stream: true })
        }
        text += decoder.decode()
        // A login or error page of a portal in front of the server.
        if (text.trimStart().startsWith('<')) throw notWebdav()
        return { text, ...etagOf(response) }
    }, etag === undefined ? {} : { 'If-None-Match': etag })
    const read = async (name: string): Promise<CloudFile | undefined> => {
        const file = await get(name)
        return file === 'unchanged' ? undefined : file
    }

    type PutResult = { written: true; etag?: string } | 'changed' | 'locked'
    /** `changed`: the condition did not hold. */
    const put = (name: string, body: Uint8Array<ArrayBuffer>, condition: Record<string, string>, retry = true): Promise<PutResult> => request('PUT', name, (response) => {
        if (response.ok) return { written: true as const, ...etagOf(response) }
        if (response.status === 412) return 'changed' as const
        if (response.status === 423) return 'locked' as const
        if (retry && (response.status === 404 || response.status === 409)) return 'no-folder' as const
        throw refused(response)
    }, { 'Content-Type': 'application/json', ...condition }, body).then(async (result) => {
        if (result !== 'no-folder') return result
        await prepare()
        return put(name, body, condition, false)
    })

    return {
        prepare, read,
        readUnless: (etag, name) => get(name, etag),
        async write(name, text, previous) {
            const body = new TextEncoder().encode(text)
            if (body.byteLength > maxBytes) throw tooLarge()
            let condition: Record<string, string> | undefined = previous === undefined ? { 'If-None-Match': '*' } : previous.etag === undefined ? undefined : { 'If-Match': uploadEtag(previous.etag) }
            const waits = [...LOCKED_WAITS_MS]
            for (;;) {
                const result = condition ? await put(name, body, condition) : 'changed'
                if (typeof result === 'object') return result
                if (result === 'locked') {
                    const milliseconds = waits.shift()
                    if (milliseconds === undefined) throw new TranslationError('STORAGE_FAILED', 'Another device is writing this file. Try again later.', { reason: 'sync-contended' })
                    await wait(milliseconds)
                } else {
                    if (condition && Object.keys(condition).length === 0) throw refused(new Response(null, { status: 412 }))
                    // Without an ETag, or when the server refused it although nothing changed: compare the content instead.
                    condition = {}
                }
                const current = await read(name)
                if (current?.text !== previous?.text) return { written: false, current }
            }
        },
    }
}
