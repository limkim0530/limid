import { PROVIDER_MODELS_TOTAL_BYTES } from '@limid/contracts/provider-models'
import type { ProviderDialectId, ProviderProtocol } from '@limid/contracts'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startFixtureServer, type RecordedRequest } from './fixture-server'
import { createStreamHold, type StreamHold } from './stream-hold'

export type ModelsFixtureFamily = 'openai' | 'anthropic' | 'gemini' | 'azure'
export type ModelsFixtureScenario = 'small' | 'normal' | 'paged' | 'empty' | 'unavailable' | 'method-unavailable' | 'invalid' | 'later-failure' | 'limit' | 'slow' | 'oversized' | 'html' | 'redirect' | 'auth' | 'rate'
    | 'proxy' | 'proxy-paged' | 'proxy-later-invalid' | 'proxy-error' | 'proxy-path' | 'proxy-slow-page' | 'proxy-normal'
export const MODELS_FIXTURE_KEY = 'synthetic-models-key'
export const MODELS_FIXTURE_CURSOR = 'next token /+='
export const MODELS_FIXTURE_LONG_ID = 'long-' + 'x'.repeat(175)
export const MODELS_FIXTURE_IDS = ['existing', ...Array.from({ length: 105 }, (_, index) => `model-${index}`), 'Case', 'case', '模型-🐈', MODELS_FIXTURE_LONG_ID]
export const MODELS_FIXTURE_PROXY_IDS = ['gemini-3.1-pro-preview', 'Case', 'case', '模型-🐈', 'inner space', 'models/nested']

export interface RecordedModelsRequest {
    method: string; url: string; family: ModelsFixtureFamily; scenario: ModelsFixtureScenario
    headers: Record<string, string>; bodyBytes: number; completed: boolean; aborted: boolean
}
export interface ProviderModelsFixtureServer {
    baseUrl: string
    requests: RecordedModelsRequest[]
    translationRequests: RecordedRequest[]
    connectionBase(protocol: ProviderProtocol, dialect: ProviderDialectId, scenario?: ModelsFixtureScenario): string
    pageUrl(name?: string): string
    holdNextResponse(phase?: 'first-page' | 'later-page'): () => void
    close(): Promise<void>
}

async function body(req: IncomingMessage): Promise<Buffer> {
    const chunks: Uint8Array[] = []
    for await (const chunk of req) chunks.push(chunk as Uint8Array)
    return Buffer.concat(chunks)
}

/** Loopback-only synthetic lists; the unchanged generation fixture handles explicit test/translation POSTs. */
export async function startProviderModelsFixtureServer(options: { port?: number } = {}): Promise<ProviderModelsFixtureServer> {
    const generation = await startFixtureServer()
    const requests: RecordedModelsRequest[] = []
    const holds = new Set<StreamHold>()
    let pending: { phase: 'first-page' | 'later-page'; hold: StreamHold } | undefined
    const server = createServer((req, res) => {
        const handle = async (): Promise<void> => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1')
            const match = /^\/discovery\/(openai|anthropic|gemini|azure)\/([a-z-]+)(\/.*)?$/.exec(url.pathname)
            if (req.method === 'GET' && match && url.pathname.endsWith('/models')) {
                const family = match[1] as ModelsFixtureFamily, scenario = match[2] as ModelsFixtureScenario
                const headers: Record<string, string> = {}
                for (const name of ['authorization', 'api-key', 'x-api-key', 'anthropic-version', 'x-goog-api-key', 'cookie']) {
                    const value = req.headers[name]
                    if (typeof value === 'string') headers[name] = value
                }
                const record: RecordedModelsRequest = { method: req.method, url: req.url ?? '/', family, scenario, headers, bodyBytes: 0, completed: false, aborted: false }
                requests.push(record)
                const later = url.searchParams.has('pageToken') || url.searchParams.has('after_id')
                const hold = pending && (pending.phase === 'later-page') === later ? pending.hold : undefined
                if (hold) pending = undefined
                res.on('finish', () => { record.completed = true })
                res.on('close', () => { if (!record.completed) record.aborted = true; hold?.release() })
                record.bodyBytes = (await body(req)).byteLength
                if (hold) { await hold.wait; if (record.aborted) return }
                const json = (payload: unknown, status = 200, extra: Record<string, string> = {}): void => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...extra }).end(JSON.stringify(payload)) }
                const list = (ids: readonly string[], more = false): unknown => family === 'gemini'
                    ? { models: ids.map(id => ({ name: 'models/' + id, supportedGenerationMethods: ['do-not-infer-capabilities'] })), ...(more ? { nextPageToken: MODELS_FIXTURE_CURSOR } : {}) }
                    : { data: ids.map(id => ({ id, capabilities: { doNotCopy: true } })), ...(family === 'anthropic' ? { has_more: more, ...(more ? { last_id: MODELS_FIXTURE_CURSOR } : {}) } : {}) }
                if (family === 'gemini' && scenario.startsWith('proxy')) {
                    const proxyList = (names: readonly string[], nextPageToken: string | null = null): unknown => ({
                        models: names.map(name => ({ name, supportedGenerationMethods: null, description: 'private-models-body' })), error: null, nextPageToken,
                    })
                    if (scenario === 'proxy-error') { json({ ...(proxyList(['valid-before-error']) as Record<string, unknown>), error: { code: 500, message: 'private-models-body' } }); return }
                    if (scenario === 'proxy-path') { json(proxyList(['valid-before-bad-row', 'wrong/a'])); return }
                    if (scenario === 'proxy-paged' || scenario === 'proxy-later-invalid' || scenario === 'proxy-slow-page') {
                        const next = url.searchParams.get('pageToken')
                        if (next === null) { json(proxyList(['page-first', 'models/page-first', 'Case'], MODELS_FIXTURE_CURSOR)); return }
                        if (next !== MODELS_FIXTURE_CURSOR) { json({ error: 'invalid cursor' }, 400); return }
                        if (scenario === 'proxy-slow-page') {
                            json(proxyList(['late-old-model'])); return
                        }
                        json(proxyList(scenario === 'proxy-later-invalid' ? ['valid-before-bad-row', 'wrong/a'] : ['models/Case', 'case', 'page-second']))
                        return
                    }
                    json(proxyList(scenario === 'proxy-normal' ? [...MODELS_FIXTURE_IDS, 'models/Case'] : ['gemini-3.1-pro-preview', 'models/gemini-3.1-pro-preview', 'Case', 'case', '模型-🐈', 'inner space', 'models/models/nested']))
                    return
                }
                if (scenario === 'unavailable' || scenario === 'method-unavailable') { json({ error: { message: 'private-models-body' } }, scenario === 'unavailable' ? 404 : 405); return }
                if (scenario === 'auth') { json({ error: { message: 'private-models-body' } }, 401); return }
                if (scenario === 'rate') { json({ error: { message: 'private-models-body' } }, 429, { 'retry-after': '2' }); return }
                if (scenario === 'redirect') { res.writeHead(302, { location: generation.baseUrl + '/unexpected-models' }).end(); return }
                if (scenario === 'html') { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>private-models-body</html>'); return }
                if (scenario === 'empty') { json(family === 'gemini' ? {} : list([])); return }
                if (scenario === 'invalid') { json(list(['valid-before-bad-row', ' bad-id'])); return }
                if (scenario === 'oversized') { json({ ...(list(['valid-before-large-body']) as Record<string, unknown>), padding: 'x'.repeat(PROVIDER_MODELS_TOTAL_BYTES) }); return }
                if (scenario === 'limit') { json(list(Array.from({ length: 1001 }, (_, index) => `bounded-${index}`))); return }
                if (scenario === 'paged' || scenario === 'later-failure') {
                    const next = url.searchParams.get(family === 'gemini' ? 'pageToken' : 'after_id')
                    if (next === null) json(list(['page-first', 'Case'], true))
                    else if (next !== MODELS_FIXTURE_CURSOR) json({ error: 'invalid cursor' }, 400)
                    else if (scenario === 'later-failure') json({ error: { message: 'private-models-body' } }, 503)
                    else json(list(['Case', 'case', 'page-second']))
                    return
                }
                if (scenario === 'slow') {
                    json(list(['late-old-model']))
                    return
                }
                json(list(scenario === 'normal' ? [...MODELS_FIXTURE_IDS, 'Case'] : ['existing', 'discovered-a', 'discovered-b']))
                return
            }
            // Preserve the protocol suffix, headers and exact request body when forwarding to the existing local fixture.
            const payload = await body(req)
            const target = generation.baseUrl + (match?.[3] ?? url.pathname) + url.search
            const headers: Record<string, string> = {}
            for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string' && !['host', 'connection', 'content-length'].includes(name)) headers[name] = value
            const method = req.method ?? 'GET'
            const response = await fetch(target, { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: new Uint8Array(payload) }) })
            res.writeHead(response.status, Object.fromEntries(response.headers.entries())).end(Buffer.from(await response.arrayBuffer()))
        }
        void handle().catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
    })
    await new Promise<void>(resolve => server.listen(options.port ?? 0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`
    return {
        baseUrl, requests, translationRequests: generation.requests,
        connectionBase(protocol, dialect, scenario = 'small') {
            const family = protocol === 'anthropic-messages' ? 'anthropic' : protocol === 'gemini-generate-content' ? 'gemini' : dialect === 'azure' ? 'azure' : 'openai'
            const suffix = family === 'azure' ? '/openai/v1' : family === 'openai' ? '/v1' : family === 'gemini' ? '/v1beta' : ''
            return `${baseUrl}/discovery/${family}/${scenario}${suffix}`
        },
        pageUrl: (name = 'basic') => `${baseUrl}/pages/${name}`,
        holdNextResponse(phase = 'first-page') {
            if (pending) throw new Error('A models response hold is already pending')
            const hold = createStreamHold(true, () => { holds.delete(hold); if (pending?.hold === hold) pending = undefined })
            holds.add(hold); pending = { phase, hold }
            return () => hold.release()
        },
        async close() {
            for (const hold of holds) hold.release()
            server.closeAllConnections()
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
            await generation.close()
        },
    }
}
