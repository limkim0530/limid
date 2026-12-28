import type { SettingsPortMessageV1, SettingsProjectionV1 } from '@limid/contracts'
import { parseSettingsPortMessage } from './page-settings-parser'

type PortListener = (message: SettingsPortMessageV1) => void
interface Connection {
    port: chrome.runtime.Port
    onMessage: (raw: unknown) => void
    onDisconnect: () => void
}
interface Reconnect { timer?: ReturnType<typeof setTimeout> }

/**
 * Long-lived `settings.v1` port with reconnect: the worker pushes redacted
 * settings projections and vocabulary change signals to content scripts,
 * including after a worker restart.
 */
function subscribeSettingsPort(listener: PortListener): () => void {
    let stopped = false
    let current: Connection | undefined
    let reconnect: Reconnect | undefined

    const retire = (connection: Connection, disconnect: boolean): void => {
        if (current === connection) current = undefined
        // Each cleanup is independent: an extension reload may make any Chrome method throw.
        try { connection.port.onMessage.removeListener(connection.onMessage) } catch { /* extension reloaded */ }
        try { connection.port.onDisconnect.removeListener(connection.onDisconnect) } catch { /* extension reloaded */ }
        if (disconnect) { try { connection.port.disconnect() } catch { /* extension reloaded */ } }
    }
    const scheduleReconnect = (): void => {
        if (stopped || current || reconnect) return
        const pending: Reconnect = {}
        reconnect = pending
        pending.timer = setTimeout(() => {
            if (stopped || reconnect !== pending) return
            reconnect = undefined
            connect()
        }, 1000)
    }
    const connect = (): void => {
        if (stopped || current) return
        let connection: Connection | undefined
        try {
            const port = chrome.runtime.connect({ name: 'settings.v1' })
            const next: Connection = {
                port,
                onMessage(raw) {
                    if (stopped || current !== next) return
                    const message = parseSettingsPortMessage(raw)
                    if (message !== undefined) listener(message)
                },
                onDisconnect() {
                    if (stopped || current !== next) return
                    retire(next, false)
                    scheduleReconnect()
                },
            }
            connection = next
            current = next
            port.onMessage.addListener(next.onMessage)
            if (stopped || current !== next) { retire(next, true); return }
            port.onDisconnect.addListener(next.onDisconnect)
            if (stopped || current !== next) retire(next, true)
        } catch {
            if (connection) retire(connection, true)
            scheduleReconnect()
        }
    }
    connect()
    return () => {
        if (stopped) return
        stopped = true
        const pending = reconnect
        reconnect = undefined
        if (pending?.timer !== undefined) clearTimeout(pending.timer)
        const connection = current
        current = undefined
        if (connection) retire(connection, true)
    }
}

/** Content scripts receive only redacted projections, including after a worker restart. */
export function subscribeSettingsProjection(listener: (settings: SettingsProjectionV1) => void): () => void {
    return subscribeSettingsPort((message) => {
        if (message.type === 'settings.projection') listener(message.payload)
    })
}

/** Fires when the vocabulary changed on any surface, so a card can refresh its "Save word" state. */
export function subscribeVocabularyChanges(listener: () => void): () => void {
    return subscribeSettingsPort((message) => {
        if (message.type === 'vocabulary.changed') listener()
    })
}
