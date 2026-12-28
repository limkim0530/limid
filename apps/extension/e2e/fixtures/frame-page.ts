import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FramePageServer {
    origin: string
    crossOrigin: string
    url: string
    connectionCount(): Promise<number>
    close(): Promise<void>
}
const text = (name: string): string => `${name} selected text.\nLine two 🌍 stays here.`
export const FRAME_CONTROL_VALUE = 'Before hello world after'
export const frameText = text

function documentPage(name: string, extra = '', fragment?: string): string {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title>
<style>body{font:16px/1.5 system-ui;margin:12px;color:#17243a;background:#f6f8fc}p{white-space:pre-wrap;overflow-wrap:anywhere}textarea,input{display:block;width:90%;max-width:460px;box-sizing:border-box;font:16px/1.5 system-ui;margin:8px 0}iframe{display:block;border:2px solid #8192aa;margin-top:12px}button{margin:4px}</style></head>
<body><p id="text" tabindex="0">${text(name)}</p><p><span id="word">Serendipity</span></p>
<textarea id="field" rows="2">${FRAME_CONTROL_VALUE}</textarea><input id="text-input" value="${FRAME_CONTROL_VALUE}"><input id="password" type="password" value="parent-and-sibling-secret">
<div id="editable" contenteditable="true">Editable text stays here.</div>${extra}
${fragment ? `<script>location.hash=${JSON.stringify(fragment)}</script>` : ''}
</body></html>`
}

/** Two real origins/hosts, named frames and unique inherited URL fragments. No extension API or sender injection. */
export async function startFramePageServer(): Promise<FramePageServer> {
    let origin = '', crossOrigin = ''
    const servers: Server[] = []
    const serve = (path: string): string => {
        if (path.startsWith('/frames')) {
            const srcdoc = documentPage('Srcdoc', '', 'frame-srcdoc').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
            const trusted = documentPage('Trusted sandbox', '', 'frame-trusted').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
            const opaque = documentPage('Opaque srcdoc').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
            return documentPage('Top', `<div id="controls">
<button id="add" onclick="if(!document.querySelector('#dynamic')){const f=document.createElement('iframe');f.id='dynamic';f.name='frame-dynamic';f.src='${origin}/dynamic';f.width='480';f.height='360';document.body.append(f)}">Add dynamic</button>
<button id="remove" onclick="document.querySelector('#dynamic')?.remove()">Remove dynamic</button>
<button id="navigate" onclick="document.querySelector('#dynamic').src='${origin}/replacement'">Navigate dynamic</button>
<button id="spa" onclick="history.pushState({},'', '/frames/blocked')">Parent SPA</button>
<button id="query" onclick="history.pushState({state:1},'', '/frames?state=1')">Parent query</button></div>
<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;align-items:start">
<section><h2>Same origin</h2><iframe id="same" name="frame-same" src="${origin}/same" width="480" height="360"></iframe></section>
<section><h2>Cross origin with nested document</h2><iframe id="cross" name="frame-cross" src="${crossOrigin}/cross" width="640" height="640"></iframe></section>
<section><h2>Inherited srcdoc</h2><iframe id="srcdoc" name="frame-srcdoc" srcdoc="${srcdoc}" width="480" height="360"></iframe></section>
<section><h2>Inherited blank</h2><iframe id="blank" name="frame-blank" width="480" height="360"></iframe></section>
<section><h2>Trusted sandbox</h2><iframe id="trusted" name="frame-trusted" sandbox="allow-scripts allow-same-origin" srcdoc="${trusted}" width="480" height="360"></iframe></section>
<section><h2>Opaque HTTP sandbox</h2><iframe id="opaque" name="frame-opaque-http" sandbox="allow-scripts" src="${origin}/opaque" width="480" height="360"></iframe></section>
<section><h2>Opaque inherited sandbox</h2><iframe id="opaque-srcdoc" name="frame-opaque-srcdoc" sandbox="allow-scripts" srcdoc="${opaque}" width="480" height="360"></iframe></section>
</div><script>const b=document.querySelector('#blank');b.contentDocument.open();b.contentDocument.write(${JSON.stringify(documentPage('Blank', '', 'frame-blank')).replaceAll('<', '\\u003c')});b.contentDocument.close();</script>`)
        }
        if (path === '/cross') return documentPage('Cross', `<iframe id="nested" name="frame-nested" src="${origin}/nested" width="480" height="360"></iframe>`)
        const names: Record<string, string> = { '/same': 'Same', '/nested': 'Nested', '/dynamic': 'Dynamic', '/replacement': 'Replacement', '/opaque': 'Opaque HTTP' }
        return documentPage(names[path] ?? 'Other')
    }
    const start = async (): Promise<number> => {
        const server = createServer((request, response) => {
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            response.end(serve(new URL(request.url ?? '/', 'http://localhost').pathname))
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        servers.push(server)
        return (server.address() as AddressInfo).port
    }
    origin = `http://127.0.0.1:${await start()}`
    crossOrigin = `http://localhost:${await start()}`
    let closing: Promise<void> | undefined
    return { origin, crossOrigin, url: origin + '/frames',
        connectionCount: async () => (await Promise.all(servers.map(server => new Promise<number>((resolve, reject) => server.getConnections((error, count) => error ? reject(error) : resolve(count)))))).reduce((sum, count) => sum + count, 0),
        close: () => {
        closing ??= Promise.all(servers.map(server => new Promise<void>((resolve, reject) => {
            // The browser context is still alive here. Stop accepting before closing its active HTTP connections.
            server.close(error => error ? reject(error) : resolve())
            server.closeAllConnections()
        }))).then(() => undefined)
        return closing
    } }
}
