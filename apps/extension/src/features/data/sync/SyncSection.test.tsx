import type { SyncState } from '@limid/contracts/sync'
import { setImmediate as nextTask } from 'node:timers/promises'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../../i18n/react'
import { optionsMessages } from '../../../i18n/messages/options'
import { RequestError } from '../../../platform/chrome/runtime/request-error'
import type { SyncClient } from '../../../platform/chrome/runtime/sync-client'
import { GeneralSectionContext, type GeneralSectionScope } from '../../settings/general-section-context'
import { SyncSection } from './SyncSection'

const connection = { url: 'https://dav.example/me/', username: 'me', blocks: { settings: true, vocabulary: true, history: false }, keys: false }
const idle: SyncState = { running: false, results: {} }
const connected: SyncState = { connection, running: false, syncedAt: Date.UTC(2026, 11, 24, 8), results: {} }
const done = { status: 'done' as const, added: 0, updated: 0, removed: 0, uploaded: 0, overflow: 0 }
const problem = (reason: string) => ({ code: 'NETWORK_FAILED' as const, message: 'internal', retryable: true, reason })

function fakeSync(initial: SyncState) {
    const listeners = new Set<() => void>()
    let state = initial
    const answer = (next: SyncState): SyncState => { state = next; return next }
    return {
        answer,
        client: {
            status: vi.fn<SyncClient['status']>(async () => state),
            connect: vi.fn<SyncClient['connect']>(async () => state),
            setBlocks: vi.fn<SyncClient['setBlocks']>(async (blocks) => answer({ ...state, connection: { ...connection, blocks } })),
            setKeys: vi.fn<SyncClient['setKeys']>(async ({ on }) => answer({ ...state, connection: { ...connection, keys: on }, results: { settings: done } })),
            run: vi.fn<SyncClient['run']>(async () => state),
            disconnect: vi.fn<SyncClient['disconnect']>(async () => answer(idle)),
            subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        },
        change: async (next: SyncState): Promise<void> => { state = next; await act(async () => { for (const listener of listeners) listener() }); await flush() },
    }
}

let root: Root
let element: HTMLDivElement
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

const flush = async (): Promise<void> => { await act(async () => { await nextTask() }) }
async function render(client: SyncClient, props: { dirty?: boolean; locale?: 'en' | 'zh-CN'; scope?: GeneralSectionScope } = {}): Promise<void> {
    const section = <SyncSection client={client} dirty={props.dirty ?? false} />
    await act(async () => { root.render(<LocaleProvider locale={props.locale ?? 'en'}>{props.scope ? <GeneralSectionContext value={props.scope}>{section}</GeneralSectionContext> : section}</LocaleProvider>) })
    await flush()
}
const buttons = (): string[] => Array.from(element.querySelectorAll('button')).map((item) => item.textContent ?? '')
const button = (text: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((item) => item.textContent === text)
    if (!found) throw new Error(`button ${text} missing; have ${buttons().join(', ')}`)
    return found
}
const labelled = (label: string): HTMLInputElement => {
    const found = Array.from(element.querySelectorAll('label')).find((item) => item.textContent === label)?.querySelector('input')
    if (!found) throw new Error(`field ${label} missing`)
    return found
}
const click = async (target: HTMLElement): Promise<void> => { await act(async () => { target.focus(); target.click() }); await flush() }
const type = async (label: string, value: string): Promise<void> => {
    await act(async () => {
        const input = labelled(label)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}
const texts = (selector: string): string[] => Array.from(element.querySelectorAll(selector)).map((item) => item.textContent ?? '')

describe('SyncSection', () => {
    it('connects with the entered server and the selected blocks, and forgets the password', async () => {
        const fake = fakeSync(idle)
        fake.client.connect.mockImplementation(async () => fake.answer({ ...connected, results: { settings: { ...done, uploaded: 1 }, vocabulary: { ...done, added: 2, uploaded: 3 } } }))
        await render(fake.client)
        expect(buttons()).toEqual(['Set up sync'])
        await click(button('Set up sync'))
        expect(document.activeElement).toBe(labelled('WebDAV address'))
        expect(['Settings', 'Vocabulary', 'History'].map((name) => labelled(name).checked)).toEqual([true, true, false])
        expect(button('Connect and sync').disabled).toBe(true)
        await type('WebDAV address', ' https://dav.example/me ')
        await type('User name', 'me')
        await type('Password', 'secret')
        await click(labelled('History'))
        expect(element.textContent).toContain('unencrypted')
        await click(button('Connect and sync'))
        expect(fake.client.connect).toHaveBeenCalledExactlyOnceWith({ url: 'https://dav.example/me', username: 'me', password: 'secret', blocks: { settings: true, vocabulary: true, history: true } })
        expect(texts('[data-backup-results] li')).toEqual(['Settings: sent to the server.', 'Vocabulary: 2 added here, 3 sent.'])
        expect(document.activeElement).toBe(button('Sync now'))
        await click(button('Change connection'))
        expect([labelled('WebDAV address').value, labelled('User name').value, labelled('Password').value]).toEqual(['https://dav.example/me/', 'me', ''])
        await click(button('Connect and sync'))
        expect(fake.client.connect.mock.calls[1]?.[0]).not.toHaveProperty('password')
    })

    it('says that a login may be left out and where the API keys are, and keeps a password only for the same user', async () => {
        const later = 'Once connected, you can select them'
        const fake = fakeSync(idle)
        await render(fake.client)
        await click(button('Set up sync'))
        expect(element.textContent).toContain('If the server needs no login, leave the user name and password empty.')
        expect(element.textContent).toContain(later)
        await click(labelled('Settings'))
        expect(element.textContent).not.toContain('API keys')
        await click(labelled('Settings'))
        await type('WebDAV address', 'https://dav.example/')
        await click(button('Connect and sync'))
        expect(fake.client.connect).toHaveBeenCalledExactlyOnceWith({ url: 'https://dav.example/', username: '', password: '', blocks: { settings: true, vocabulary: true, history: false } })
        await fake.change(connected)
        await click(button('Change connection'))
        expect(labelled('Password').placeholder).toBe('Leave empty to keep the current one')
        expect(element.textContent).toContain(later)
        await type('User name', '')
        expect(labelled('Password').placeholder).toBe('')
        await click(button('Connect and sync'))
        expect(fake.client.connect.mock.calls[1]?.[0]).toEqual({ url: 'https://dav.example/me/', username: '', blocks: connection.blocks })
    })

    it('keeps the form with a readable reason when connecting fails', async () => {
        const fake = fakeSync(idle)
        fake.client.connect.mockRejectedValue(new RequestError(problem('sync-auth')))
        await render(fake.client, { locale: 'zh-CN' })
        await click(button('设置同步'))
        await type('WebDAV 地址', 'https://dav.example/')
        await click(button('连接并同步'))
        expect(texts('[role=alert]')).toEqual(['服务器拒绝访问，请检查地址、用户名和密码。'])
        expect(labelled('WebDAV 地址').value).toBe('https://dav.example/')
        expect(document.activeElement).toBe(button('连接并同步'))
        await click(button('取消'))
        expect(buttons()).toEqual(['设置同步'])
    })

    it('says that a server of the local network without https is not encrypted, while typing and once connected', async () => {
        const notices = (): string[] => texts('[role=note]')
        const fake = fakeSync(idle)
        await render(fake.client)
        await click(button('Set up sync'))
        for (const address of ['http://', 'http://localhost:8080/dav', 'https://192.168.1.20/dav', 'http://dav.example/']) {
            await type('WebDAV address', address)
            expect(notices(), address).toEqual([])
        }
        await type('WebDAV address', ' http://192.168.1.20:5005/dav')
        const notice = ['This address uses plain http. Your password and the synced data travel unencrypted on your local network.']
        expect(notices()).toEqual(notice)
        await click(button('Cancel'))
        expect(notices()).toEqual([])
        await fake.change({ ...connected, connection: { ...connection, url: 'http://nas.local/dav' } })
        expect(notices()).toEqual(notice)
        await click(button('Change connection'))
        expect(notices()).toEqual(notice)
        await type('WebDAV address', 'https://nas.local/dav')
        expect(notices()).toEqual([])
    })

    it('applies a changed selection at once and needs one block to sync', async () => {
        const fake = fakeSync(connected)
        await render(fake.client)
        expect(element.querySelector('[data-last-sync]')?.textContent).toContain('2026')
        let save = (): void => undefined
        fake.client.setBlocks.mockImplementationOnce((blocks) => new Promise((resolve) => { save = () => resolve(fake.answer({ ...connected, connection: { ...connection, blocks } })) }))
        await click(labelled('Settings'))
        expect([labelled('Settings').checked, labelled('Settings').disabled]).toEqual([false, true])
        await act(async () => save())
        await flush()
        expect(labelled('Settings').checked).toBe(false)
        expect(document.activeElement).toBe(labelled('Settings'))
        await click(labelled('Vocabulary'))
        expect(fake.client.setBlocks.mock.calls.map(([blocks]) => blocks)).toEqual([{ settings: false, vocabulary: true, history: false }, { settings: false, vocabulary: false, history: false }])
        expect(button('Sync now').disabled).toBe(true)
    })

    it('shows the running sync and only its own counts', async () => {
        let finish = (_state: SyncState): void => undefined
        const fake = fakeSync({ ...connected, results: { vocabulary: { ...done, added: 4 } } })
        fake.client.run.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
        await render(fake.client)
        expect(texts('[data-backup-results] li')).toEqual([])
        await click(button('Sync now'))
        expect(button('Syncing…').disabled).toBe(true)
        expect(labelled('Settings').disabled).toBe(true)
        await act(async () => finish({ ...connected, results: { settings: done, vocabulary: { ...done, removed: 1, overflow: 2 } } }))
        await flush()
        expect(texts('[data-backup-results] li')).toEqual(['Settings: no changes.', 'Vocabulary: 1 deleted here. No room for 2 more on this device.'])
        expect(document.activeElement).toBe(button('Sync now'))
    })

    it('asks for a side on a conflict and names the settings', async () => {
        const conflict = (first: boolean): SyncState => ({ ...connected, results: { settings: { status: 'conflict', parts: ['history', 'history', 'speech'], first } } })
        const fake = fakeSync(conflict(false))
        fake.client.run.mockImplementation(async () => fake.answer(connected))
        await render(fake.client)
        const text = element.querySelector('[data-sync-conflict] p')?.textContent ?? ''
        expect(text).toContain('changed on this device and on the server')
        expect(text.match(/History/g)).toHaveLength(1)
        await fake.change(conflict(true))
        expect(element.querySelector('[data-sync-conflict] p')?.textContent).toContain('have different settings')
        await click(button('Use the server’s'))
        expect(fake.client.run).toHaveBeenLastCalledWith('cloud')
        expect(element.querySelector('[data-sync-conflict]')).toBeNull()
        await fake.change(conflict(false))
        await click(button('Use this device’s'))
        expect(fake.client.run).toHaveBeenLastCalledWith('local')
    })

    it('keeps showing failures and missing keys of the last sync', async () => {
        const fake = fakeSync({ ...connected, error: problem('sync-offline') })
        await render(fake.client)
        expect(texts('[role=alert]')).toEqual(['Could not reach the server. Check the address and your connection.'])
        await fake.change({ ...connected, results: { settings: { ...done, updated: 1, missingKeys: ['Work', 'Home'] }, history: { status: 'failed', error: problem('sync-cloud-newer') } } })
        expect(texts('[data-backup-results] li')).toEqual(['History: The file on the server comes from a newer version of the extension. Update this device first.'])
        expect(texts('.notice')).toEqual(['Enter the API keys of Work, Home under Providers to use them on this device.'])
    })

    it('returns to the saved selection when it cannot be changed', async () => {
        const fake = fakeSync(connected)
        fake.client.setBlocks.mockRejectedValue(new RequestError(problem('sync-local')))
        await render(fake.client)
        await click(labelled('History'))
        expect(labelled('History').checked).toBe(false)
        expect(texts('[role=alert]')).toEqual(['The data on this device could not be read or saved.'])
    })

    it('disconnects in two steps', async () => {
        const fake = fakeSync(connected)
        await render(fake.client)
        await click(button('Disconnect'))
        expect(document.activeElement).toBe(button('Disconnect now'))
        expect(fake.client.disconnect).not.toHaveBeenCalled()
        await click(button('Keep'))
        await click(button('Disconnect'))
        await click(button('Disconnect now'))
        expect(fake.client.disconnect).toHaveBeenCalledOnce()
        expect(document.activeElement).toBe(button('Set up sync'))
    })

    it('waits for unsaved page changes, but not to disconnect', async () => {
        const fake = fakeSync({ ...connected, results: { settings: { status: 'conflict', parts: ['speech'], first: false } } })
        await render(fake.client, { dirty: true })
        expect(['Sync now', 'Use this device’s', 'Use the server’s'].map((name) => button(name).disabled)).toEqual([true, true, true])
        expect(element.textContent).toContain(optionsMessages.en['backup.saveFirst'])
        expect(button('Disconnect').disabled).toBe(false)
        await click(button('Change connection'))
        expect(button('Connect and sync').disabled).toBe(true)
    })

    it('drops the typed password and an open confirmation when the group is left', async () => {
        const leave = new Set<() => void>()
        const scope: GeneralSectionScope = { current: () => true, canStart: () => true, onLeave: (listener) => { leave.add(listener); return () => { leave.delete(listener) } }, onAdopt: () => () => undefined, beginOperation: () => undefined }
        const fake = fakeSync(connected)
        await render(fake.client, { scope })
        await click(button('Disconnect'))
        await act(async () => { for (const listener of leave) listener() })
        expect(buttons()).toContain('Disconnect')
        await click(button('Change connection'))
        await type('Password', 'secret')
        await act(async () => { for (const listener of leave) listener() })
        expect(labelled('Password').value).toBe('')
        await click(button('Cancel'))
        await click(labelled('API keys'))
        await type('Passphrase', 'correct horse')
        await act(async () => { for (const listener of leave) listener() })
        expect(labelled('Passphrase').value).toBe('')
    })

    const available: SyncState = { ...connected, results: { settings: { ...done, missingKeys: ['Work'], keys: 'available' } } }
    const locked: SyncState = { ...connected, connection: { ...connection, keys: true }, results: { settings: { ...done, keys: 'locked' } } }

    it('turns key sync on with a repeated passphrase', async () => {
        const fake = fakeSync(connected)
        await render(fake.client)
        expect(Array.from(element.querySelectorAll('.checkbox')).map((item) => item.textContent)).toEqual(['Settings', 'API keys', 'Vocabulary', 'History'])
        expect(element.textContent).toContain('Voices and the pause switch stay on this device. API keys are synced only when selected.')
        await click(labelled('API keys'))
        expect(fake.client.setKeys).not.toHaveBeenCalled()
        expect(texts('#sync-keys-problem')).toEqual(['Use at least 8 characters.'])
        await type('Passphrase', 'correct horse')
        expect(texts('#sync-keys-problem')).toEqual(['The two passphrases do not match.'])
        expect(button('Turn on').disabled).toBe(true)
        await type('Repeat passphrase', 'correct horse')
        await click(button('Turn on'))
        expect(fake.client.setKeys).toHaveBeenCalledExactlyOnceWith({ on: true, passphrase: 'correct horse', replace: false })
        expect(element.querySelector('[type=password]')).toBeNull()
        expect(document.activeElement).toBe(labelled('API keys'))
        expect(labelled('API keys').checked).toBe(true)
        expect(element.textContent).not.toContain('API keys are')
        expect(texts('[data-backup-results] li')).toEqual(['Settings: no changes.'])
        let save = (): void => undefined
        fake.client.setKeys.mockImplementationOnce(() => new Promise((resolve) => { save = () => resolve(fake.answer(connected)) }))
        await click(labelled('API keys'))
        expect(fake.client.setKeys).toHaveBeenLastCalledWith({ on: false })
        expect([labelled('API keys').checked, labelled('API keys').disabled]).toEqual([false, true])
        await act(async () => save())
        await flush()
        expect(labelled('API keys').checked).toBe(false)
        expect(document.activeElement).toBe(labelled('API keys'))
        fake.client.setKeys.mockRejectedValueOnce(new RequestError(problem('sync-local')))
        await fake.change({ ...connected, connection: { ...connection, keys: true } })
        await click(labelled('API keys'))
        expect(labelled('API keys').checked).toBe(true)
        expect(texts('[role=alert]')).toEqual(['The data on this device could not be read or saved.'])
    })

    it('unlocks keys that are on the server already, and says where missing ones are', async () => {
        const fake = fakeSync(available)
        await render(fake.client)
        expect(texts('.notice')).toEqual(['Enter the API keys of Work under Providers to use them on this device. Or select “API keys” above and enter the passphrase to get them from the server.'])
        await click(labelled('API keys'))
        expect(element.querySelectorAll('[type=password]')).toHaveLength(1)
        fake.client.setKeys.mockRejectedValueOnce(new RequestError(problem('sync-passphrase')))
        await type('Passphrase', 'battery staple')
        await click(button('Unlock'))
        expect(texts('[role=alert]')).toEqual(['The passphrase is wrong. Enter the one you set on the other device, or set a new one.'])
        expect(document.activeElement).toBe(labelled('Passphrase'))
        await type('Passphrase', 'correct horse')
        expect(texts('[role=alert]')).toEqual([])
        await click(button('Unlock'))
        expect(fake.client.setKeys).toHaveBeenLastCalledWith({ on: true, passphrase: 'correct horse', replace: false })
        expect(element.querySelector('[type=password]')).toBeNull()
    })

    it('asks for one passphrase once the server turns out to have keys', async () => {
        const fake = fakeSync(connected)
        fake.client.setKeys.mockRejectedValueOnce(new RequestError(problem('sync-passphrase')))
        await render(fake.client)
        await click(labelled('API keys'))
        await type('Passphrase', 'battery staple')
        await type('Repeat passphrase', 'battery staple')
        await click(button('Turn on'))
        expect(element.querySelectorAll('[type=password]')).toHaveLength(1)
        expect(buttons()).toEqual(expect.arrayContaining(['Unlock', 'Set a new passphrase']))
        // Clearing the checkbox starts over.
        await click(labelled('API keys'))
        expect(fake.client.setKeys).toHaveBeenCalledOnce()
        expect(texts('[role=alert]')).toEqual([])
    })

    it('needs the new passphrase after it was changed elsewhere, or replaces the keys', async () => {
        const fake = fakeSync(locked)
        await render(fake.client, { locale: 'zh-CN' })
        expect(texts('.notice')).toEqual(['需要输入新的口令才能继续同步密钥。'])
        expect(labelled('API 密钥').checked).toBe(true)
        await click(button('重新设置口令'))
        expect(element.querySelectorAll('[type=password]')).toHaveLength(2)
        expect(document.activeElement).toBe(labelled('口令'))
        await click(button('取消'))
        expect(buttons()).toContain('解锁')
        await click(button('重新设置口令'))
        await type('口令', 'battery staple')
        await type('再次输入口令', 'battery staple')
        await click(button('重新设置口令'))
        expect(fake.client.setKeys).toHaveBeenCalledExactlyOnceWith({ on: true, passphrase: 'battery staple', replace: true })
        expect(element.querySelector('[type=password]')).toBeNull()
    })

    it('offers keys with the settings only, not while the connection changes, and not with unsaved changes', async () => {
        const fake = fakeSync(locked)
        await render(fake.client, { dirty: true })
        await type('Passphrase', 'correct horse')
        expect(button('Unlock').disabled).toBe(true)
        await click(button('Change connection'))
        expect(element.textContent).not.toContain('Enter the new passphrase')
        await click(button('Cancel'))
        await click(labelled('Settings'))
        expect(Array.from(element.querySelectorAll('.checkbox')).map((item) => item.textContent)).toEqual(['Settings', 'Vocabulary', 'History'])
    })

    it('words every reason the worker can answer with in both languages', () => {
        const reasons = ['address', 'password', 'auth', 'offline', 'timeout', 'redirect', 'not-webdav', 'no-folder', 'server', 'busy', 'full', 'too-large', 'cloud-newer', 'cloud-invalid', 'contended', 'local', 'passphrase']
        for (const locale of ['en', 'zh-CN'] as const) for (const reason of reasons) expect(optionsMessages[locale]).toHaveProperty([`sync.error.sync-${reason}`])
    })
})
