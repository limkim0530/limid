import { test, expect } from '@playwright/test'
import { once } from 'node:events'
import { Agent, get } from 'node:http'
import { connect, createServer, type Socket } from 'node:net'
import { startFramePageServer, type FramePageServer } from '../fixtures/frame-page'

/** A failing watchdog only; fixture completion must come from the real server callbacks. */
async function closed(promise: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        await Promise.race([promise, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('The frame listeners did not close with their clients still alive')), 1_500)
        })])
    } finally { clearTimeout(timer) }
}

async function portsReleased(server: FramePageServer): Promise<void> {
    for (const origin of [server.origin, server.crossOrigin]) {
        const listener = createServer()
        try {
            listener.listen(Number(new URL(origin).port), '127.0.0.1')
            await once(listener, 'listening')
        } finally {
            if (listener.listening) await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
        }
    }
}

test('frame listeners close completed keep-alive clients and release both ports', async () => {
    const server = await startFramePageServer()
    const agent = new Agent({ keepAlive: true })
    try {
        for (const origin of [server.origin, server.crossOrigin]) {
            await new Promise<void>((resolve, reject) => {
                get(origin + '/same', { agent }, response => { response.resume(); response.once('end', resolve) }).once('error', reject)
            })
        }
        expect(Object.values(agent.freeSockets).flat()).toHaveLength(2)
        const closing = server.close()
        expect(server.close()).toBe(closing)
        await closed(closing)
        expect(server.close()).toBe(closing)
        await portsReleased(server)
    } finally { agent.destroy(); await server.close() }
})

test('frame listeners terminate incomplete HTTP headers before browser teardown, with one shared close result', async () => {
    const server = await startFramePageServer()
    const clients: Socket[] = []
    const disconnected: Promise<unknown[]>[] = []
    const resetErrors: NodeJS.ErrnoException[] = []
    try {
        for (const origin of [server.origin, server.crossOrigin]) {
            const url = new URL(origin)
            const client = connect(Number(url.port), '127.0.0.1')
            clients.push(client)
            client.on('error', error => resetErrors.push(error))
            disconnected.push(new Promise(resolve => client.once('close', () => resolve([]))))
            await once(client, 'connect')
            client.write(`GET /same HTTP/1.1\r\nHost: ${url.host}\r\n`)
        }
        await expect.poll(() => server.connectionCount()).toBe(2)
        expect(clients.every(client => !client.destroyed)).toBe(true)
        const closing = server.close()
        expect(server.close()).toBe(closing)
        await closed(closing)
        await Promise.all(disconnected)
        expect(resetErrors.every(error => error.code === 'ECONNRESET')).toBe(true)
        expect(clients.every(client => client.destroyed)).toBe(true)
        expect(server.close()).toBe(closing)
        await portsReleased(server)
    } finally { clients.forEach(client => client.destroy()); await server.close() }
})

test('frame listeners also close after a client disconnects before teardown', async () => {
    const server = await startFramePageServer()
    const client = connect(Number(new URL(server.origin).port), '127.0.0.1')
    try {
        await once(client, 'connect')
        client.write('GET /same HTTP/1.1\r\nHost: frame-test\r\n')
        await expect.poll(() => server.connectionCount()).toBe(1)
        const disconnected = once(client, 'close')
        client.destroy()
        await disconnected
        await closed(server.close())
        await portsReleased(server)
    } finally { client.destroy(); await server.close() }
})
