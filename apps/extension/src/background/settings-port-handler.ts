import { projectSettings, type SettingsPortMessageV1, type Settings } from '@limid/contracts'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { isExtensionPage, isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import { projectPageSettings } from './site-policy-handler'

export interface SettingsPortLike {
    sender?: MessageSenderInfo | undefined
    disconnect(): void
    postMessage(message: SettingsPortMessageV1): void
    onDisconnect: { addListener(listener: () => void): void }
}

/** Existing Settings/vocabulary notifications; content receives only its current sanitized projection. */
export function createSettingsPortHandler(deps: { extensionId: string; frames: FrameContextReader; settings: Pick<SettingsRepository, 'load'> }) {
    const ports = new Map<SettingsPortLike, number>()
    const post = (port: SettingsPortLike, message: SettingsPortMessageV1): void => {
        if (!ports.has(port)) return
        try { port.postMessage(message) } catch { ports.delete(port) }
    }
    const project = async (port: SettingsPortLike, settings: Settings, ticket: number): Promise<void> => {
        const sender = port.sender
        if (!sender) return
        const content = isWebPageContentScript(sender, deps.extensionId)
        const context = content ? await deps.frames.resolveSender(sender) : undefined
        if (ports.get(port) !== ticket || content && !context) return
        post(port, { version: 1, type: 'settings.projection', payload: context ? projectPageSettings(settings, context.policyUrls) : projectSettings(settings) })
    }
    return {
        connect(port: SettingsPortLike): void {
            const sender = port.sender
            if (!sender || (!isExtensionPage(sender, deps.extensionId, 'options.html') && !isExtensionPage(sender, deps.extensionId, 'sidepanel.html') && !isWebPageContentScript(sender, deps.extensionId))) {
                port.disconnect()
                return
            }
            const ticket = 1
            ports.set(port, ticket)
            port.onDisconnect.addListener(() => ports.delete(port))
            void deps.settings.load().then(settings => {
                if (ports.get(port) === ticket) return project(port, settings, ticket)
            }).catch(() => { /* Runtime get reports current errors; no global projection on an unproved page. */ })
        },
        settingsChanged(settings: Settings): void {
            for (const [port, previous] of ports) {
                const ticket = previous + 1
                ports.set(port, ticket)
                void project(port, settings, ticket).catch(() => undefined)
            }
        },
        broadcast(message: SettingsPortMessageV1): void {
            for (const port of ports.keys()) post(port, message)
        },
    }
}
