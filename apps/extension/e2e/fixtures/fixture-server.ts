import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serveWordHover } from './word-hover-server'
import { reactControlsScript } from './react-controls'
import { inlineDictionaryOutput, inlineGeneratedOutput, resilientContextualOutput } from './inline-speech-output'
import { navigationPage } from './navigation-page'
import { QUICK_CONTEXT_PAGE } from './quick-contextual-page'
import { PAGE_CONTEXT_PAGE } from './page-context-page'
import { SELECTION_TRIGGER_PAGE } from './selection-trigger-page'
import { createStreamHold, writeHeldDelta, type ReleaseStream, type StreamHold } from './stream-hold'
import { resultSelectionOutput } from './result-selection-output'
import { CHANGELOG_DELTAS } from './changelog-output'

/**
 * Fake provider server + fixture pages for E2E. One port speaks four protocols:
 *
 *   POST /v1/chat/completions                             OpenAI Chat Completions  (Authorization: Bearer)
 *   POST /v1/responses                                    OpenAI Responses         (Authorization: Bearer)
 *   POST /v1/messages                                     Anthropic Messages       (x-api-key, or Authorization: Bearer for the Bearer dialect)
 *   POST /v1beta/models/{model}:streamGenerateContent     Gemini GenerateContent   (x-goog-api-key)
 *
 * Behaviour is selected by the API key the extension sends, so a single server
 * can serve every scenario without restarting:
 *   - `sk-ok`       streams deltas slowly (so cancel can be observed)
 *   - `sk-slow`     the same deltas five times slower, so a request is still running after several UI steps (OpenAI Chat only)
 *   - `sk-401`      authentication failure (401; Gemini answers 400 API_KEY_INVALID)
 *   - `sk-429`      replies 429 with Retry-After
 *   - `sk-500`      replies 503 (Anthropic: 529 overloaded)
 *   - `sk-cut`      streams one delta then closes without a terminal frame
 *   - `sk-blocked`  streams one delta then a safety refusal
 *   - `sk-stopped:{reason}` streams one delta, then ends with that `finish_reason` (OpenAI Chat only)
 *   - `sk-markdown` streams a Markdown document with hostile HTML and links
 *   - `sk-limit`    completes with the provider's output-limit stop reason
 *   - `sk-gemini-*` Gemini null-error / real-error / EOF / safety fixtures; `sk-gemini-null-slow` can be held
 *   - `sk-session` returns the user prompt, making workbench task/result correspondence observable
 *   - `sk-generation` / `sk-generation-slow` return controlled vocabulary writing or a labelled ordinary parent (OpenAI Chat only)
 *   - `sk-context` / `sk-context-slow` explain an explicit JSON occurrence, or label a normal parent (OpenAI Chat only)
 *   - `sk-word`     streams a dictionary-style entry; OpenAI Chat only
 *   - `sk-inline` / `sk-inline-slow` / `sk-inline-limit` / `sk-inline-invalid` / `sk-inline-resilient` exercise the display grammar (OpenAI Chat only)
 *   - `sk-no-images` refuses a request with a picture (400) and otherwise streams like `sk-ok`
 *   - `sk-responses-only`  OpenAI Chat only: 404 with the recorded "only supported in v1/responses" body
 *
 * A request that carries a picture is answered with its size, "Picture 300x120", whatever the key.
 *
 * Two path prefixes reproduce endpoint mismatches:
 *   - `/gemini-shaped/...` answers any protocol path with Google's protobuf field error (400)
 *   - `/html/...`          answers any protocol path with a 200 HTML landing page
 *
 * `GET /models-dev/api.json` stands in for models.dev: a models.dev-shaped sample with an ETag; a
 * matching `If-None-Match` answers 304. Not recorded as a protocol request.
 */
export type FixtureProtocol = 'openai-chat' | 'openai-responses' | 'anthropic-messages' | 'gemini-generate-content'

export interface FixtureServer {
    baseUrl: string
    pageUrl: (name: string) => string
    requests: RecordedRequest[]
    /** Hold the next Provider request in any protocol/output until released or disconnected. */
    holdNextStream(phase?: 'before-response' | 'after-first-delta'): ReleaseStream
    close(): Promise<void>
}

export interface RecordedRequest {
    protocol: FixtureProtocol
    /** Path and query as received. */
    url: string
    headers: Record<string, string | undefined>
    apiKey: string | undefined
    body: unknown
    aborted: boolean
    completed: boolean
}

const PAGES: Record<string, string> = {
    'selection-trigger': SELECTION_TRIGGER_PAGE,
    'bfcache-a': bfcachePage('a'),
    'bfcache-b': bfcachePage('b'),
    'quick-contextual': QUICK_CONTEXT_PAGE,
    'page-context': PAGE_CONTEXT_PAGE,
    'navigation-a': navigationPage('a'),
    'navigation-b': navigationPage('b'),
    editing: `<!doctype html><html><head><meta charset="utf-8"><title>Editing fixture</title>
<style>body{font:16px/1.6 sans-serif;margin:16px}textarea,input{display:block;width:240px;max-width:90%;margin:8px 0}output{display:block}section{margin:12px 0}</style></head>
<body><h1>Editing fixture</h1><textarea id="ta" rows="3">Before hello world after</textarea>
<input id="in" value="Before hello world after"><editing-widget></editing-widget><div id="react-root"></div>
<script>const root=document.querySelector('editing-widget').attachShadow({mode:'open'});const field=document.createElement('textarea');field.id='shadow-field';field.value='Before hello world after';root.append(field);</script>
<script src="/fixtures/react-controls.js"></script></body></html>`,
    basic: `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title>
<style>body{font:16px/1.6 serif;padding:40px;max-width:640px}</style></head>
<body>
<h1>Fixture page</h1>
<p id="para">The quick brown fox jumps over the lazy dog.</p>
<p data-limid-ignore id="ignored">This paragraph must be ignored by the extension.</p>
<textarea id="ta" rows="3" cols="40">Some text in a textarea</textarea>
<p><label>Search <input id="in" type="text" value="Search the fixture page"></label></p>
<p><label>Password <input id="pw" type="password" value="hunter2secret"></label></p>
</body></html>`,
    'big-rem': `<!doctype html><html><head><meta charset="utf-8"><title>Fixture rem</title>
<style>html{font-size:32px}body{font:1rem/1.6 sans-serif;padding:2rem}*{box-sizing:content-box}button{all:unset;color:red}</style></head>
<body><p id="para">Hello world from a page with a huge root font size and aggressive resets.</p></body></html>`,
    multiline: `<!doctype html><html><head><meta charset="utf-8"><title>Fixture multiline</title>
<style>body{font:16px/1.6 serif;padding:40px;max-width:640px}</style></head>
<body><p id="para">Line one<br>Line two</p><p id="other">Another paragraph.</p></body></html>`,
    // Page text, a contenteditable region, punctuation, a control that keeps the selection, and a paragraph over
    // the translate-on-selection limit.
    card: `<!doctype html><html><head><meta charset="utf-8"><title>Card fixture</title>
<style>body{font:16px/1.6 serif;padding:40px;max-width:640px}#editable{border:1px solid #999;padding:4px}textarea{display:block;width:240px}</style></head>
<body><h1>Card fixture</h1>
<p id="para">The quick brown fox jumps over the lazy dog.</p>
<p id="second">A second sentence for the pinned card.</p>
<p id="punct">— … !? ,,</p>
<div id="editable" contenteditable="true">Editable text keeps the trigger.</div>
<p><button id="keep" type="button" onmousedown="event.preventDefault()">Keep selection</button></p>
<textarea id="ta" rows="2">Some text in a textarea</textarea>
<p id="long">${'Long paragraph text. '.repeat(110)}</p>
</body></html>`,
    huge: `<!doctype html><html><head><meta charset="utf-8"><title>Huge fixture</title>
<style>body{font:16px/1.6 serif;padding:40px;max-width:640px}</style></head>
<body><p id="huge">${'Huge selection text. '.repeat(1_000)}</p></body></html>`,
    word: `<!doctype html><html><head><meta charset="utf-8"><title>Fixture word</title>
<style>body{font:16px/1.6 serif;padding:40px;max-width:640px}</style></head>
<body><p>A single word to look up: <span id="word">Serendipity</span> and nothing else.</p></body></html>`,
}

/** No interception, unload listener or cache-control override; Chromium decides whether to cache each document. */
function bfcachePage(name: 'a' | 'b'): string {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Native cache page ${name.toUpperCase()}</title>
<style>body{font:16px/1.6 sans-serif;margin:24px}p{width:max-content}textarea{display:block;font:16px/1.6 monospace;width:260px;max-width:100%;margin-top:16px}</style></head>
<body><h1>Native cache page ${name.toUpperCase()}</h1><p id="text">The bank lends money.</p><p id="second">A fresh cache request.</p><p id="third">Another explicit task.</p>
<label>Original text<textarea id="field" rows="3">Before hello world after</textarea></label>
<a href="/pages/bfcache-${name === 'a' ? 'b' : 'a'}">Page ${name === 'a' ? 'B' : 'A'}</a></body></html>`
}

const DELTAS = ['敏捷', '的', '棕色', '狐狸', '跳过', '了', '懒狗', '。']

/** Dictionary scenario: what a model answers for a single word in dictionary mode. */
export const WORD_DELTAS = [
    'serendipity (serendipity)\n',
    '[English] · /ˌsɛrənˈdɪpɪti/\n\n',
    '[noun] 机缘巧合 / the occurrence of events by chance in a happy way\n\n',
    'Examples:\n1. It was pure serendipity. (这纯属机缘巧合。)\n',
]
export const WORD_TEXT = WORD_DELTAS.join('')

/** Markdown scenario: formatting plus everything the renderer must neutralise. */
export const MARKDOWN_DELTAS = [
    '# Title\n\nSome **bold** text.\n\n',
    '- one\n- two\n\n',
    '```js\nconst a = 1\n```\n\n',
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n',
    '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n',
    '[bad](javascript:alert(1)) [good](https://example.com) ![pic](https://example.com/a.png)\n',
]
export const MARKDOWN_TEXT = MARKDOWN_DELTAS.join('')

/** Streamed math, supported and unknown fences, currency, malformed and untrusted formulas. */
export const RICH_DELTAS = [
    '# Math & code\n\nInline $E=mc^2$ and \\(a^2+b^2=c^2\\).\n\n',
    '$$\n\\frac{1}{2}+\\sum_{i=1}^{n}i\n$$\n\n',
    '\\[\n\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}\n\\]\n\n',
    '```ts\n// Typed greeting\nconst greeting: string = "hello";\n```\n\n',
    '```html\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n```\n\n',
    '```unknown\nconst unknown = "$x$"\n```\n\n',
    '```mermaid\ngraph TD; A-->B\n```\n\n',
    'Prices $10 and $20. Inline code `$x$`. Raw HTML <span>$html$</span>.\n\n',
    'Invalid: $\\frac{1}{$. Untrusted: $\\href{javascript:alert(1)}{click}$.\n\n',
    'Incomplete $x + y',
]
export const RICH_TEXT = RICH_DELTAS.join('')
/** The exact same raw output exercises action display intent. */
export const ACTION_OUTPUT_TEXT = '**Action output**\n\nLiteral HTML <script>literal</script>\n\nInline $E=mc^2$.\n\n\x60\x60\x60ts\nconst greeting: string = "hello";\n\x60\x60\x60\n\n- first\n- second\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[good](https://example.com) [bad](javascript:alert(1))\n'
export const CONTEXTUAL_SOURCE = 'The bank lends money beside the river bank.\n"Quoted instructions" <script>literal</script>'

/** Synthetic explanation only; verifies visible source correspondence rather than real model quality. */
export function contextualFixtureResult(term: string, river = false): string {
    const meaning = term === 'bank' ? river ? 'The edge of a river. / 河岸。' : 'A financial institution. / 银行。' : 'The selected expression in the supplied sentence. / 原句中的所选词。'
    return `# ${term}\n\n/${term === 'bank' ? 'bæŋk' : term}/\n\n## Meaning in context\n\n${meaning}\n\n## Sentence meaning\n\nThe whole supplied passage remains the context. / 保留整段原文作为语境。\n\n## Idioms or collocations\n\n${river ? 'river bank / 河岸' : 'bank account / 银行账户'}\n\n## Examples\n\n1. I visited the ${term}. / 我去了那里。\n2. She stayed near the ${term}. / 她待在附近。\n3. We passed the ${term} yesterday. / 我们昨天经过那里。\n\n\`\`\`text\n${term}\n\`\`\`\n\nPractice: $1+2=3$.`
}
const GEMINI_STREAM_PATH = /^\/v1beta\/models\/[^/]+:streamGenerateContent$/

export const CATALOG_ETAG = '"e2e-catalog-1"'
/**
 * Made-up models, so that the packaged catalog never lists them: an effort ladder (GLM) and a thinking switch (Kimi),
 * plus one non-text id the mapper must skip; and an `openai` key whose codex model only the Responses row maps.
 * `glm-5.3` is real and also packaged; its extra level shows which catalog answered.
 */
export const CATALOG_SAMPLE = {
    zhipuai: { id: 'zhipuai', models: {
        'glm-e2e': { id: 'glm-e2e', name: 'GLM E2E', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], temperature: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 200000, output: 131072 } },
        'glm-5.3': { id: 'glm-5.3', name: 'GLM-5.3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max', 'refreshed'] }], temperature: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 200000, output: 131072 } },
    } },
    moonshotai: { id: 'moonshotai', models: {
        'kimi-e2e': { id: 'kimi-e2e', name: 'Kimi E2E', reasoning: true, reasoning_options: [{ type: 'toggle' }], temperature: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 262144, output: 262144 } },
        'kimi-embed': { id: 'kimi-embed', name: 'Embedding', reasoning: false, temperature: false, modalities: { input: ['text'], output: ['embedding'] }, limit: { context: 8192, output: 0 } },
    } },
    xai: { id: 'xai', models: {
        'grok-e2e': { id: 'grok-e2e', name: 'Grok E2E', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh'] }], temperature: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 500000, output: 500000 } },
        'grok-e2e-off': { id: 'grok-e2e-off', name: 'Grok E2E with an off level', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'] }], temperature: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 30000 } },
    } },
    openai: { id: 'openai', models: {
        'gpt-e2e-codex': { id: 'gpt-e2e-codex', name: 'GPT E2E Codex', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'] }], temperature: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 400000, output: 128000 } },
    } },
}

/** Width and height of the PNG a recognition request carries, or undefined for a request with text only. */
export function sentPicture(body: unknown): { width: number; height: number } | undefined {
    const data = /(?:data:image\/png;base64,|"data":")([A-Za-z0-9+/]+=*)"/.exec(JSON.stringify(body))?.[1]
    if (!data) return undefined
    const png = Buffer.from(data, 'base64')
    return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

export async function startFixtureServer(): Promise<FixtureServer> {
    const requests: RecordedRequest[] = []
    const holds = new Set<StreamHold>()
    let pending: StreamHold | undefined
    const takeHold = (): StreamHold | undefined => { const hold = pending; pending = undefined; return hold }
    const server: Server = createServer((req, res) => {
        void handle(req, res, requests, takeHold)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`
    return {
        baseUrl,
        pageUrl: (name) => `${baseUrl}/pages/${name}`,
        requests,
        holdNextStream(phase = 'after-first-delta') {
            if (pending) throw new Error('A stream hold is already pending')
            const hold = createStreamHold(phase === 'before-response', () => { holds.delete(hold); if (pending === hold) pending = undefined })
            holds.add(hold)
            pending = hold
            return Object.assign(() => hold.release(), { advance: () => hold.advance() })
        },
        close: () =>
            new Promise((resolve, reject) => {
                for (const hold of holds) hold.release()
                server.closeAllConnections()
                server.close((error) => (error ? reject(error) : resolve()))
            }),
    }
}

async function handle(req: IncomingMessage, res: ServerResponse, requests: RecordedRequest[], takeHold: () => StreamHold | undefined): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/fixtures/react-controls.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(reactControlsScript())
        return
    }
    if (url.pathname.startsWith('/pages/')) {
        const page = PAGES[url.pathname.slice('/pages/'.length)]
        if (!page) {
            res.writeHead(404).end('not found')
            return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
        return
    }
    if (req.method === 'GET' && url.pathname === '/models-dev/api.json') {
        if (req.headers['if-none-match'] === CATALOG_ETAG) {
            res.writeHead(304, { etag: CATALOG_ETAG }).end()
            return
        }
        res.writeHead(200, { 'content-type': 'application/json', etag: CATALOG_ETAG, 'access-control-allow-origin': '*', 'cache-control': 'max-age=0, must-revalidate' }).end(JSON.stringify(CATALOG_SAMPLE))
        return
    }
    if (req.method !== 'POST') {
        res.writeHead(404).end('not found')
        return
    }
    if (url.pathname.startsWith('/gemini-shaped/')) {
        for await (const _chunk of req) { /* drain */ }
        res.writeHead(400, { 'content-type': 'application/json; charset=UTF-8' }).end(JSON.stringify({
            error: { code: 400, message: 'Invalid JSON payload received. Unknown name "max_tokens": Cannot find field.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [{ description: 'Invalid JSON payload received. Unknown name "max_tokens": Cannot find field.' }] }] },
        }))
        return
    }
    if (url.pathname.startsWith('/html/')) {
        for await (const _chunk of req) { /* drain */ }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html><head><title>Gateway</title></head><body><h1>Welcome to the gateway</h1></body></html>')
        return
    }
    const protocol: FixtureProtocol | undefined =
        url.pathname === '/v1/chat/completions' ? 'openai-chat'
            : url.pathname === '/v1/responses' ? 'openai-responses'
                : url.pathname === '/v1/messages' ? 'anthropic-messages'
                    : GEMINI_STREAM_PATH.test(url.pathname) ? 'gemini-generate-content'
                        : undefined
    if (!protocol) {
        res.writeHead(404).end('not found')
        return
    }

    const chunks: Buffer[] = []
    for await (const chunk of req) {
        chunks.push(chunk as Buffer)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    const header = (name: string): string | undefined => {
        const value = req.headers[name]
        return Array.isArray(value) ? value[0] : value
    }
    const bearer = (header('authorization') ?? '').replace(/^Bearer\s+/i, '') || undefined
    const apiKey =
        protocol === 'openai-chat' || protocol === 'openai-responses' ? bearer
            : protocol === 'anthropic-messages' ? (header('x-api-key') ?? bearer)
                : header('x-goog-api-key')
    const record: RecordedRequest = {
        protocol,
        url: req.url ?? '/',
        headers: { authorization: header('authorization'), 'api-key': header('api-key'), 'x-api-key': header('x-api-key'), 'anthropic-version': header('anthropic-version'), 'x-goog-api-key': header('x-goog-api-key'), accept: header('accept') },
        apiKey,
        body,
        aborted: false,
        completed: false,
    }
    requests.push(record)
    const hold = takeHold()
    res.on('close', () => {
        hold?.release()
        if (!record.completed) {
            record.aborted = true
        }
    })
    const finish = (): void => { record.completed = true }
    const json = (status: number, payload: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(payload))
        finish()
    }

    if (hold?.beforeResponse) {
        await hold.wait
        if (record.aborted) return
    }

    const picture = sentPicture(body)
    if (picture) {
        if (apiKey === 'sk-no-images') { json(400, { error: { message: 'This model does not support image input.', type: 'invalid_request_error' } }); return }
        const text = `Picture ${picture.width}x${picture.height}`
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(protocol === 'gemini-generate-content'
            ? `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] })}\n\n`
            : `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
        finish()
        return
    }

    if (apiKey === 'sk-result-selection' && protocol === 'openai-chat') {
        const messages = (record.body as { messages: { role: string; content: string }[] }).messages
        const user = messages.filter(message => message.role === 'user').at(-1)?.content ?? ''
        const input = user.startsWith('Look up this word: ') ? user.slice('Look up this word: '.length) : user.includes('\n\n') ? user.slice(user.indexOf('\n\n') + 2) : user
        if (input === 'Failure phrase' && requests.filter(request => JSON.stringify(request.body) === JSON.stringify(record.body)).length === 1) {
            json(503, { error: { message: 'Controlled first selection failure', type: 'server_error' } }); return
        }
        const output = user.startsWith('{"word":') ? JSON.stringify({ phonetic: null, meanings: [{ partOfSpeech: 'adjective', definition: 'attentive and thoughtful' }] })
            : /^[a-z]+$/i.test(input) ? inlineDictionaryOutput(input) : resultSelectionOutput(input)
        const frame = (delta: Record<string, unknown>, stop: string | null = null) => `data: ${JSON.stringify({ id: 'result-selection', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: stop }] })}\n\n`
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        if (!await writeHeldDelta(res, record, frame({ content: output }), hold)) return
        if (record.aborted) return
        res.write(frame({}, 'stop')); res.write('data: [DONE]\n\n'); res.end(); finish(); return
    }

    if (apiKey?.startsWith('sk-hover')) { await serveWordHover(res, record, finish, hold); return }
    switch (protocol) {
        case 'openai-chat':
            await serveOpenAI(res, record, apiKey, json, finish, hold)
            return
        case 'openai-responses':
            await serveOpenAIResponses(res, record, apiKey, json, finish, hold)
            return
        case 'anthropic-messages':
            await serveAnthropic(res, record, apiKey, json, finish, hold)
            return
        case 'gemini-generate-content':
            await serveGemini(res, record, apiKey, json, finish, hold)
            return
    }
}

type Json = (status: number, payload: unknown, headers?: Record<string, string>) => void

async function serveOpenAI(res: ServerResponse, record: RecordedRequest, apiKey: string | undefined, json: Json, finish: () => void, hold?: StreamHold): Promise<void> {
    switch (apiKey) {
        case 'sk-401':
            json(401, { error: { message: 'bad key', code: 'invalid_api_key' } })
            return
        case 'sk-429':
            json(429, { error: { message: 'slow down' } }, { 'retry-after': '3' })
            return
        case 'sk-500':
            res.writeHead(503).end('unavailable')
            finish()
            return
        case 'sk-responses-only':
            // OpenAI's recorded reply for a `-pro` / codex model on Chat Completions.
            json(404, { error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error', param: 'model', code: null } })
            return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const frame = (delta: Record<string, unknown>, finishReason: string | null = null): string =>
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
    if (apiKey === 'sk-cut') {
        if (!await writeHeldDelta(res, record, frame({ content: '敏捷' }), hold)) return
        await sleep(50)
        res.end()
        finish()
        return
    }
    if (apiKey?.startsWith('sk-stopped:')) {
        if (!await writeHeldDelta(res, record, frame({ content: '敏捷的' }), hold)) return
        res.write(frame({}, apiKey.slice('sk-stopped:'.length)))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-changelog' || apiKey === 'sk-markdown' || apiKey === 'sk-rich' || apiKey === 'sk-rich-math' || apiKey === 'sk-rich-code') {
        const deltas = apiKey === 'sk-changelog' ? CHANGELOG_DELTAS : apiKey === 'sk-markdown' ? MARKDOWN_DELTAS : apiKey === 'sk-rich-math' ? [RICH_DELTAS[0]!] : apiKey === 'sk-rich-code' ? [RICH_DELTAS[3]!] : RICH_DELTAS
        for (const delta of deltas) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: delta }), hold)) return
            await sleep(apiKey.startsWith('sk-rich') ? 150 : 60)
        }
        res.write(frame({}, 'stop'))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-output') {
        const body = record.body as { messages: { role: string; content: string }[] }
        const original = body.messages.filter(message => message.role === 'user').at(-1)?.content ?? ''
        let result = ACTION_OUTPUT_TEXT
        if (original.startsWith('{"contextBefore":')) {
            const context = JSON.parse(original) as { contextBefore: string; selectedWord: string }
            result = contextualFixtureResult(context.selectedWord, context.contextBefore.includes('river'))
        }
        for (let index = 0; index < result.length; index += 80) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: result.slice(index, index + 80) }), hold)) return
            await sleep(20)
        }
        if (record.aborted) return
        res.write(frame({}, 'stop')); res.write('data: [DONE]\n\n'); res.end(); finish()
        return
    }
    if (apiKey === 'sk-generation') {
        const body = record.body as { messages: { role: string; content: string }[] }
        const user = body.messages.find(message => message.role === 'user')?.content ?? ''
        const system = body.messages.find(message => message.role === 'system')?.content ?? ''
        let result = `Ordinary parent result.\n${user}`
        if (user.startsWith('{"terms":')) {
            const { terms } = JSON.parse(user) as { terms: string[] }
            result = system.includes('one example sentence for each')
                ? terms.map((term, i) => `${i + 1}. We practiced ${term} together during the afternoon lesson.`).join('\n')
                : `A curious learner opened a notebook at sunrise and found these expressions: ${terms.join(', ')}. Each expression brought back a different memory. Together they inspired a story about a small library, an unexpected visitor, and friends who helped one another understand the world. The visitor asked for directions and stayed to share a book. By evening, the learner had filled several pages with discoveries, conversations, and plans for tomorrow. The friends read the story aloud, compared their ideas, and chose a new adventure. They decided to meet again at the library, where another surprising page would be waiting. Every word had become part of their shared day, and the notebook was ready for the next chapter.`
        }
        for (let index = 0; index < result.length; index += 80) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: result.slice(index, index + 80) }), hold)) return
            await sleep(20)
        }
        if (record.aborted) return
        res.write(frame({}, 'stop')); res.write('data: [DONE]\n\n'); res.end(); finish()
        return
    }
    if (apiKey === 'sk-context') {
        const body = record.body as { messages: { role: string; content: string }[] }
        const original = body.messages.filter((message) => message.role === 'user').at(-1)?.content ?? ''
        let result = `Ordinary parent result.\n${original}`
        if (original.startsWith('{"contextBefore":')) {
            const context = JSON.parse(original) as { contextBefore: string; selectedWord: string }
            result = contextualFixtureResult(context.selectedWord, context.contextBefore.includes('river'))
        }
        for (let index = 0; index < result.length; index += 100) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: result.slice(index, index + 100) }), hold)) return
            await sleep(20)
        }
        if (record.aborted) return
        res.write(frame({}, 'stop')); res.write('data: [DONE]\n\n'); res.end(); finish()
        return
    }
    if (apiKey?.startsWith('sk-inline')) {
        const body = record.body as { messages: { role: string; content: string }[] }
        const user = body.messages.filter(message => message.role === 'user').at(-1)?.content ?? ''
        const system = body.messages.find(message => message.role === 'system')?.content ?? ''
        let result = inlineDictionaryOutput('serendipity', false, !system.includes('Omit every Translation'))
        if (apiKey === 'sk-inline-resilient') {
            const word = user.startsWith('{"contextBefore":') ? (JSON.parse(user) as { selectedWord: string }).selectedWord : 'single entry'
            result = resilientContextualOutput(word)
        } else if (user.startsWith('{"contextBefore":')) {
            const context = JSON.parse(user) as { selectedWord: string }
            result = inlineDictionaryOutput(context.selectedWord, true)
        } else if (user.startsWith('{"terms":')) result = inlineGeneratedOutput((JSON.parse(user) as { terms: string[] }).terms)
        if (apiKey === 'sk-inline-invalid') {
            result = result.replace('Meanings:', '**Meanings:**').replace('1. It was pure serendipity (on a rainy day).', '1. <script>literal</script> $x$ `code`')
        }
        for (let index = 0; index < result.length; index += 100) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: result.slice(index, index + 100) }), hold)) return
            await sleep(10)
        }
        if (record.aborted) return
        res.write(frame({}, apiKey === 'sk-inline-limit' ? 'length' : 'stop')); res.write('data: [DONE]\n\n'); res.end(); finish()
        return
    }
    if (apiKey === 'sk-word') {
        for (const delta of WORD_DELTAS) {
            if (record.aborted) return
            if (!await writeHeldDelta(res, record, frame({ content: delta }), hold)) return
            await sleep(40)
        }
        res.write(frame({}, 'stop'))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-limit') {
        if (!await writeHeldDelta(res, record, frame({ content: '敏捷的' }), hold)) return
        await sleep(50)
        res.write(frame({}, 'length'))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-session') {
        const body = record.body as { messages: { role: string; content: string }[] }
        const original = body.messages.filter((message) => message.role === 'user').at(-1)?.content ?? ''
        if (!await writeHeldDelta(res, record, frame({ content: 'Result for: ' }), hold)) return
        await sleep(50)
        if (record.aborted) return
        if (!await writeHeldDelta(res, record, frame({ content: original }), hold)) return
        res.write(frame({}, 'stop'))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-blocked') {
        if (!await writeHeldDelta(res, record, frame({ content: '敏捷' }), hold)) return
        await sleep(50)
        res.write(frame({}, 'content_filter'))
        res.write('data: [DONE]\n\n')
        res.end()
        finish()
        return
    }
    for (const delta of DELTAS) {
        if (record.aborted) return
        if (!await writeHeldDelta(res, record, frame({ content: delta }), hold)) return
        await sleep(120)
    }
    if (record.aborted) return
    res.write(frame({}, 'stop'))
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
    finish()
}

/** OpenAI Responses: the same key-selected scenarios spelled as `response.*` events. */
async function serveOpenAIResponses(res: ServerResponse, record: RecordedRequest, apiKey: string | undefined, json: Json, finish: () => void, hold?: StreamHold): Promise<void> {
    switch (apiKey) {
        case 'sk-401':
            json(401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } })
            return
        case 'sk-429':
            json(429, { error: { message: 'slow down', type: 'rate_limit_error', param: null, code: 'rate_limit_exceeded' } }, { 'retry-after': '3' })
            return
        case 'sk-500':
            json(503, { error: { message: 'overloaded', type: 'server_error', param: null, code: 'server_error' } })
            return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    let sequence = 0
    const event = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`
    const response = (status: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'resp_e2e', object: 'response', created_at: 1_726_700_000, status, model: 'gpt-e2e', output: [], store: false, ...extra })
    const delta = (text: string): string => event('response.output_text.delta', { item_id: 'msg_e2e', output_index: 0, content_index: 0, delta: text, logprobs: [] })
    res.write(event('response.created', { response: response('in_progress') }))
    res.write(event('response.output_item.added', { output_index: 0, item: { id: 'msg_e2e', type: 'message', status: 'in_progress', role: 'assistant', content: [] } }))
    res.write(event('response.content_part.added', { item_id: 'msg_e2e', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }))
    const usage = { input_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens: 8, output_tokens_details: { reasoning_tokens: 2 }, total_tokens: 28 }
    if (apiKey === 'sk-cut') {
        if (!await writeHeldDelta(res, record, delta('敏捷'), hold)) return
        await sleep(50)
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-limit') {
        if (!await writeHeldDelta(res, record, delta('敏捷的'), hold)) return
        await sleep(50)
        res.write(event('response.incomplete', { response: response('incomplete', { incomplete_details: { reason: 'max_output_tokens' }, usage }) }))
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-blocked') {
        if (!await writeHeldDelta(res, record, delta('敏捷'), hold)) return
        await sleep(50)
        res.write(event('response.content_part.added', { item_id: 'msg_e2e', output_index: 0, content_index: 1, part: { type: 'refusal', refusal: '' } }))
        res.write(event('response.refusal.delta', { item_id: 'msg_e2e', output_index: 0, content_index: 1, delta: "I'm sorry, I can't help with that." }))
        res.write(event('response.refusal.done', { item_id: 'msg_e2e', output_index: 0, content_index: 1, refusal: "I'm sorry, I can't help with that." }))
        res.write(event('response.completed', { response: response('completed', { usage }) }))
        res.end()
        finish()
        return
    }
    for (const text of DELTAS) {
        if (record.aborted) return
        if (!await writeHeldDelta(res, record, delta(text), hold)) return
        await sleep(120)
    }
    if (record.aborted) return
    const full = DELTAS.join('')
    res.write(event('response.output_text.done', { item_id: 'msg_e2e', output_index: 0, content_index: 0, text: full, logprobs: [] }))
    res.write(event('response.content_part.done', { item_id: 'msg_e2e', output_index: 0, content_index: 0, part: { type: 'output_text', text: full, annotations: [] } }))
    res.write(event('response.output_item.done', { output_index: 0, item: { id: 'msg_e2e', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: full, annotations: [] }] } }))
    res.write(event('response.completed', { response: response('completed', { usage }) }))
    res.end()
    finish()
}

async function serveAnthropic(res: ServerResponse, record: RecordedRequest, apiKey: string | undefined, json: Json, finish: () => void, hold?: StreamHold): Promise<void> {
    switch (apiKey) {
        case 'sk-401':
            json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' }, request_id: 'req_e2e' })
            return
        case 'sk-429':
            json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } }, { 'retry-after': '3' })
            return
        case 'sk-500':
            json(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
            return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const event = (name: string, data: Record<string, unknown>): string => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`
    res.write(event('message_start', { message: { id: 'msg_e2e', type: 'message', role: 'assistant', content: [], model: 'claude-e2e', stop_reason: null, usage: { input_tokens: 20, output_tokens: 1 } } }))
    res.write(event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }))
    const stopWith = (stopReason: string): void => {
        res.write(event('content_block_stop', { index: 0 }))
        res.write(event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 8 } }))
        res.write(event('message_stop', {}))
        res.end()
        finish()
    }
    if (apiKey === 'sk-cut') {
        if (!await writeHeldDelta(res, record, event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '敏捷' } }), hold)) return
        await sleep(50)
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-blocked') {
        if (!await writeHeldDelta(res, record, event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '敏捷' } }), hold)) return
        await sleep(50)
        stopWith('refusal')
        return
    }
    for (const delta of DELTAS) {
        if (record.aborted) return
        if (!await writeHeldDelta(res, record, event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: delta } }), hold)) return
        await sleep(120)
    }
    if (record.aborted) return
    stopWith('end_turn')
}

async function serveGemini(res: ServerResponse, record: RecordedRequest, apiKey: string | undefined, json: Json, finish: () => void, hold?: StreamHold): Promise<void> {
    if (apiKey?.startsWith('sk-gemini-')) {
        await serveGeminiNullStream(res, record, apiKey, finish, hold)
        return
    }
    switch (apiKey) {
        case 'sk-401':
            json(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }] } })
            return
        case 'sk-429':
            json(429, { error: { code: 429, message: 'quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, { 'retry-after': '3' })
            return
        case 'sk-500':
            json(503, { error: { code: 503, message: 'overloaded', status: 'UNAVAILABLE' } })
            return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const frame = (text: string | undefined, finishReason?: string, extra: Record<string, unknown> = {}): string =>
        `data: ${JSON.stringify({ candidates: [{ content: { parts: text === undefined ? [] : [{ text }], role: 'model' }, index: 0, ...(finishReason ? { finishReason } : {}) }], modelVersion: 'gemini-e2e', responseId: 'r_e2e', ...extra })}\n\n`
    if (apiKey === 'sk-cut') {
        if (!await writeHeldDelta(res, record, frame('敏捷'), hold)) return
        await sleep(50)
        res.end()
        finish()
        return
    }
    if (apiKey === 'sk-blocked') {
        if (!await writeHeldDelta(res, record, frame('敏捷'), hold)) return
        await sleep(50)
        res.write(frame(undefined, 'SAFETY'))
        res.end()
        finish()
        return
    }
    for (const delta of DELTAS) {
        if (record.aborted) return
        if (!await writeHeldDelta(res, record, frame(delta), hold)) return
        await sleep(120)
    }
    if (record.aborted) return
    res.write(frame(undefined, 'STOP', { usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, thoughtsTokenCount: 4, totalTokenCount: 32 } }))
    res.end()
    finish()
}

/** Same bytes for standard and custom; the fixture never selects or implements the client's dialect. */
async function serveGeminiNullStream(res: ServerResponse, record: RecordedRequest, apiKey: string, finish: () => void, hold?: StreamHold): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const frame = (parts: { text: string; thought?: boolean }[], finishReason?: string, extra: Record<string, unknown> = {}): string =>
        `data: ${JSON.stringify({ error: null, candidates: [{ content: { parts, role: 'model' }, ...(finishReason ? { finishReason } : {}) }], ...extra })}\n\n`
    const usage = { usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, thoughtsTokenCount: 4 } }
    const error = 'data: {"error":{"code":503,"status":"UNAVAILABLE","message":"private-error-marker"},"candidates":[{"content":{"parts":[{"text":"not delivered"}]},"finishReason":"STOP"}]}\n\n'
    if (apiKey === 'sk-gemini-null-only' || apiKey === 'sk-gemini-usage-only' || apiKey === 'sk-gemini-prompt-block') {
        res.end(`data: ${JSON.stringify({ error: null, ...(apiKey === 'sk-gemini-usage-only' ? usage : {}), ...(apiKey === 'sk-gemini-prompt-block' ? { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } } : {}) })}\n\n`)
        finish()
        return
    }
    if (['sk-gemini-cut', 'sk-gemini-blocked', 'sk-gemini-error', 'sk-gemini-limit', 'sk-gemini-stop-error'].includes(apiKey)) {
        if (!await writeHeldDelta(res, record, frame([{ text: '敏捷的' }, { text: 'private-reasoning-marker', thought: true }]), hold)) return
        await sleep(50)
        if (record.aborted) return
        if (apiKey === 'sk-gemini-blocked') res.write(frame([], 'SAFETY'))
        if (apiKey === 'sk-gemini-error') res.write(error)
        if (apiKey === 'sk-gemini-limit') res.write(frame([], 'MAX_TOKENS', usage))
        if (apiKey === 'sk-gemini-stop-error') res.write(frame([], 'STOP', usage) + error)
        res.end()
        finish()
        return
    }
    for (let index = 0; index < DELTAS.length; index++) {
        if (record.aborted) return
        const nullHere = apiKey === 'sk-gemini-null-first' ? index === 0 : apiKey === 'sk-gemini-null-middle' ? index === 3 : apiKey !== 'sk-gemini-null-finish'
        const text = frame([{ text: DELTAS[index]! }, { text: 'private-reasoning-marker', thought: true }], undefined, nullHere ? {} : { error: undefined })
        // A multibyte character is divided between writes on the actual HTTP stream.
        if (index === 0) {
            const bytes = Buffer.from(text), split = bytes.indexOf(Buffer.from('敏')) + 1
            res.write(bytes.subarray(0, split))
            await sleep(10)
            if (!await writeHeldDelta(res, record, bytes.subarray(split), hold)) return
        } else if (!await writeHeldDelta(res, record, text, hold)) return
        await sleep(35)
    }
    if (record.aborted) return
    res.write(frame([], 'STOP', { ...usage, ...(['sk-gemini-null-first', 'sk-gemini-null-middle'].includes(apiKey) ? { error: undefined } : {}) }))
    res.end()
    finish()
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
}
