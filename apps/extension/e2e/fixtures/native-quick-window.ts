import { chromium, expect, type Browser, type BrowserContext, type ConnectOverCDPTransport, type Page } from '@playwright/test'
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { PreparationWindow } from './native-preparation-diagnostics-types'

interface NativeOwner { browser: Browser; child: ChildProcess; profile: string }
const owners = new WeakMap<BrowserContext, NativeOwner>()
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const ownedPath = (path: string): string => {
    const full = resolve(path)
    if (!full.startsWith(resolve(process.cwd()) + sep) || !full.includes('native-activity')) throw new Error('Native activity requires a task-owned workspace path')
    return full
}

/**
 * Playwright 1.66 emulates focus on every page even with `noDefaults`, so a background Tab would stay "visible".
 * This connection passes everything through and only turns that emulation off; the browser reports the real state.
 */
async function connectWithoutFocusEmulation(url: string): Promise<Browser> {
    const socket = new WebSocket(url)
    await new Promise<void>((resolveOpen, reject) => {
        socket.addEventListener('open', () => resolveOpen(), { once: true })
        socket.addEventListener('error', () => reject(new Error('The owned native browser refused the connection')), { once: true })
    })
    const transport: ConnectOverCDPTransport = {
        send: message => {
            const emulatesFocus = 'method' in message && message.method === 'Emulation.setFocusEmulationEnabled'
            socket.send(JSON.stringify(emulatesFocus ? { ...message, params: { enabled: false } } : message))
        },
        close: () => socket.close(),
    }
    socket.addEventListener('message', event => transport.onmessage?.(JSON.parse(String(event.data)) as object))
    socket.addEventListener('close', () => transport.onclose?.())
    return chromium.connectOverCDP(transport, { noDefaults: true })
}

/** Native-only context: no Playwright focus/visibility overrides; every other E2E keeps its existing fixture. */
export async function launchNativeQuickContext(profilePath: string, extensionDir: string, locale = 'en-US', backForwardCache = false): Promise<BrowserContext> {
    const profile = ownedPath(profilePath)
    if (process.platform === 'win32') await new Promise<void>((resolvePreparation, reject) => {
        execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('apps/extension/e2e/fixtures/prepare-native-quick-window.ps1'), '-ProfilePath', profile],
            { windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 }, error => { if (error) reject(new Error('Owned native window preparation failed', { cause: error })); else resolvePreparation() })
    })
    const child = spawn(chromium.executablePath(), ['--remote-debugging-port=0', '--user-data-dir=' + profile,
        '--disable-extensions-except=' + extensionDir, '--load-extension=' + extensionDir, '--lang=' + locale,
        '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-background-networking', '--disable-features=CalculateNativeWinOcclusion',
        '--disable-component-extensions-with-background-pages', '--disable-default-apps',
        '--window-position=-32000,-32000', ...(process.platform === 'win32' ? [] : ['--headless=new']), ...(backForwardCache ? [] : ['--disable-back-forward-cache']), 'about:blank'], { windowsHide: true, stdio: 'ignore' })
    try {
        const file = join(profile, 'DevToolsActivePort')
        for (let step = 0; step < 50 && !existsSync(file) && child.exitCode === null; step++) await pause(100)
        if (!existsSync(file)) throw new Error('The owned native browser did not start')
        const [port, path] = readFileSync(file, 'utf8').trim().split('\n')
        if (!port || !/^\d+$/.test(port) || !path?.startsWith('/devtools/browser/')) throw new Error('Invalid owned native browser address')
        const browser = await connectWithoutFocusEmulation('ws://127.0.0.1:' + port + path)
        const context = browser.contexts()[0]
        if (!context) { await browser.close(); throw new Error('Missing native default context') }
        owners.set(context, { browser, child, profile })
        return context
    } catch (error) { child.kill(); throw error }
}

export async function closeNativeQuickContext(context: BrowserContext): Promise<void> {
    const owner = owners.get(context)
    if (!owner) throw new Error('Not an owned native context')
    owners.delete(context)
    try { const session = await owner.browser.newBrowserCDPSession(); await session.send('Browser.close').catch(() => undefined) }
    finally {
        await owner.browser.close().catch(() => undefined)
        for (let step = 0; step < 30 && owner.child.exitCode === null; step++) await pause(100)
        if (owner.child.exitCode === null) {
            owner.child.kill()
            for (let step = 0; step < 10 && owner.child.exitCode === null; step++) await pause(100)
        }
    }
}

/**
 * Gives the page a unique title, by which the native helpers find its window. Windows shows a new title about 0.2 s
 * after the page set it, so this returns only when the window has it.
 */
export async function nameNativeWindow(context: BrowserContext, page: Page, name: string): Promise<void> {
    await page.evaluate(title => { document.title = title }, 'Limid-native-' + name + '-' + randomUUID())
    if (process.platform !== 'win32') return
    await expect.poll(() => inspectPreparationWindow(context, page, 1000).then(() => 'found', (error: unknown) => String((error as Error).cause ?? error)),
        { message: 'The window did not get the title of its page' }).toBe('found')
}

/** HWND and process Profile are checked again by the native script before either action. */
export async function nativeQuickWindowAction(context: BrowserContext, page: Page, action: 'Inspect' | 'Minimize' | 'Restore'): Promise<{ action: string; pid: number; hwnd: number; title: string; iconic: boolean; foreground: boolean; profileVerified: boolean }> {
    const owner = owners.get(context)
    if (owner?.child.exitCode !== null) throw new Error('Native browser owner retired')
    const title = await page.title()
    if (!title.startsWith('Limid-native-')) throw new Error('Native window requires a unique known Page title')
    const value = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('apps/extension/e2e/fixtures/native-quick-window.ps1'),
        '-ProfilePath', owner.profile, '-Title', title, '-Action', action], { windowsHide: true }).toString('utf8')) as { action: string; pid: number; hwnd: number; title: string; iconic: boolean; foreground: boolean; profileVerified: boolean }
    if (value.pid !== owner.child.pid || !value.profileVerified || !value.title.includes(title) || action !== 'Inspect' && value.iconic !== (action === 'Minimize')) throw new Error('Native window action did not match the owned browser')
    return value
}

/** Read only; asynchronous process timeout keeps diagnostics inside their collection budget. */
export async function inspectPreparationWindow(context: BrowserContext, page: Page, timeoutMs: number): Promise<PreparationWindow> {
    const owner = owners.get(context)
    if (owner?.child.exitCode !== null) throw new Error('Native browser owner unavailable')
    const title = await page.title()
    if (!title.startsWith('Limid-native-')) throw new Error('Original title not registered')
    const output = await new Promise<string>((resolveOutput, reject) => {
        execFile(join(owner.profile, 'native-quick-window-inspect.exe'), [owner.profile, title, String(owner.child.pid)],
            { windowsHide: true, timeout: Math.max(1, Math.floor(timeoutMs)), maxBuffer: 64 * 1024 },
        (error, stdout) => { if (error) reject(new Error('Owned native Inspect process failed', { cause: error })); else resolveOutput(stdout) })
    })
    const value = JSON.parse(output) as PreparationWindow & { title: string; action: string }
    if (owners.get(context) !== owner || owner.child.exitCode !== null || value.pid !== owner.child.pid || !Number.isSafeInteger(value.hwnd) || typeof value.foreground !== 'boolean' || typeof value.iconic !== 'boolean' || typeof value.profileVerified !== 'boolean' || !value.profileVerified || !value.title.includes(title) || value.action !== 'Inspect') throw new Error('Native Inspect owner mismatch')
    return { pid: value.pid, hwnd: value.hwnd, foreground: value.foreground, iconic: value.iconic, profileVerified: value.profileVerified }
}
