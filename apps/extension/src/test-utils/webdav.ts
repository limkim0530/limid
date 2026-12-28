/** One request as the server sees it; header names are lower case. */
export interface WebdavRequest { method: string; path: string; headers: Record<string, string>; body: string }
export interface WebdavReply { status: number; headers?: Record<string, string>; body?: string }

/**
 * A small WebDAV server in memory, used directly as `fetch` in unit tests and
 * behind a real port in E2E. `/dav/` exists from the start.
 */
export class MemoryWebdav {
    readonly files = new Map<string, { text: string; version: number }>()
    readonly folders = new Set(['/dav/'])
    readonly requests: WebdavRequest[] = []
    /** Undefined: the server needs no login. */
    credentials: string | undefined = 'user:secret'
    /**
     * `weakened` and `suffixed`: strong ones, which a proxy changes in compressed downloads, like nginx and Apache.
     * `refused`: strong ones that are not accepted back.
     */
    etags: 'strong' | 'weak' | 'none' | 'refused' | 'weakened' | 'suffixed' = 'strong'
    /** Whether the answer to an upload names the new ETag, which is optional. */
    putEtags = true
    /** Runs before a request is answered: change files as another device would, or return a reply to replace the server's own. */
    before: ((request: WebdavRequest) => WebdavReply | undefined | Promise<WebdavReply | undefined>) | undefined
    private version = 0

    json(name: string): Record<string, unknown> {
        const file = this.files.get(`/dav/limid/${name}`)
        if (!file) throw new Error(`${name} is not on the server`)
        return JSON.parse(file.text) as Record<string, unknown>
    }

    put(name: string, content: unknown): void {
        this.folders.add('/dav/limid/')
        this.files.set(`/dav/limid/${name}`, { text: typeof content === 'string' ? content : JSON.stringify(content), version: ++this.version })
    }

    /** Requests of one method since the last call. */
    take(method: string): string[] {
        const taken = this.requests.filter((request) => request.method === method).map((request) => request.path)
        this.requests.length = 0
        return taken
    }

    async handle(request: WebdavRequest): Promise<WebdavReply> {
        this.requests.push(request)
        const replaced = await this.before?.(request)
        if (replaced) return replaced
        const { method, path, headers, body } = request
        const authorization = headers.authorization ?? ''
        if (this.credentials !== undefined && authorization !== `Basic ${Buffer.from(this.credentials, 'utf8').toString('base64')}`) return { status: 401, headers: { 'www-authenticate': 'Basic realm="dav"' } }
        const parent = path.replace(/[^/]+\/?$/, '')
        const file = this.files.get(path)
        const { etags } = this, own = etags === 'weak' ? `W/"${file?.version}"` : `"${file?.version}"`
        const etag = (value: string): Record<string, string> => etags === 'none' ? {} : { etag: value }
        // A download is compared weakly, an upload needs the same strong one.
        const known = etags !== 'none' && etags !== 'refused' && headers['if-none-match']?.replace(/^W\//, '') === `"${file?.version}"`
        switch (method) {
            case 'MKCOL':
                if (this.folders.has(path)) return { status: 405 }
                if (!this.folders.has(parent)) return { status: 409 }
                this.folders.add(path)
                return { status: 201 }
            case 'GET':
                if (!file) return { status: 404 }
                if (known) return { status: 304, headers: etag(own) }
                return { status: 200, headers: { 'content-type': 'application/json', ...etag(etags === 'weakened' ? `W/${own}` : etags === 'suffixed' ? own.replace(/"$/, '-gzip"') : own) }, body: file.text }
            case 'PUT': {
                if (!this.folders.has(parent)) return { status: 409 }
                if (headers['if-none-match'] === '*' && file) return { status: 412 }
                if (headers['if-match'] !== undefined && (etags === 'refused' || etags === 'weak' || headers['if-match'] !== own)) return { status: 412 }
                this.files.set(path, { text: body, version: ++this.version })
                return { status: file ? 204 : 201, headers: this.putEtags ? etag(`${etags === 'weak' ? 'W/' : ''}"${this.version}"`) : {} }
            }
            default:
                return { status: 501 }
        }
    }

    readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
        const signal = init.signal
        const reply = await Promise.race([
            this.handle({ method: init.method ?? 'GET', path: new URL(input).pathname, headers: Object.fromEntries(new Headers(init.headers)), body: ArrayBuffer.isView(init.body) ? new TextDecoder().decode(init.body) : '' }),
            new Promise<never>((_resolve, reject) => { signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }) }),
        ])
        return new Response(reply.body ?? null, { status: reply.status, ...(reply.headers ? { headers: reply.headers } : {}) })
    }
}
