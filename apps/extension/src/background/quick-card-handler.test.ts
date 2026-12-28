import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { QUICK_CARD_POSITION_STORAGE_KEY, SETTINGS_STORAGE_KEY, type QuickCardPosition } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { createChromeQuickCardPositionRepository } from '../platform/chrome/storage/chrome-quick-card-position-repository'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { fakeStorageArea, TEST_SETTINGS } from '../test-utils/fakes'
import type { DiagnosticEvent } from './diagnostics'
import { createQuickCardHandler } from './quick-card-handler'
import { createRuntimeRequestHandler } from './runtime-request-handler'

const CORNER: QuickCardPosition = { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 16 } }
const request = (payload: unknown = CORNER) => ({ version: 1, type: 'quick-card.position.set', payload })
const content = (url = 'https://example.com/docs') => contentSender(url)

function setup(initial: Record<string, unknown> = { [SETTINGS_STORAGE_KEY]: { ...TEST_SETTINGS, revision: 7 } }) {
    const area = fakeStorageArea(initial)
    const writes: string[][] = []
    const set = area.set.bind(area)
    area.set = (items) => { writes.push(Object.keys(items)); return set(items) }
    const events: DiagnosticEvent[] = []
    const repository = createChromeQuickCardPositionRepository(area, { onInvalid: (issues) => events.push({ event: 'invalid', detail: issues.join('; ') }) })
    const handler = createQuickCardHandler({ frames: fakeFrameContext(), extensionId: 'ext', repository, log: (event) => events.push(event) })
    return { area, writes, events, repository, handler }
}

describe('createQuickCardHandler', () => {
    it('answers web-page content scripts of this extension only', () => {
        const { handler } = setup()
        expect(handler(request(), { id: 'other', url: 'https://example.com/', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request(), { id: 'ext', url: 'chrome-extension://ext/options.html' })).toBeUndefined()
        expect(handler(request(), { id: 'ext', url: 'chrome-extension://ext/sidepanel.html', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request(), { id: 'ext', url: 'file:///home/user/page.html', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request(), { id: 'ext', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request(), { id: 'ext', url: 'https://example.com/' })).toBeUndefined()
        expect(handler(request(), content())).toBeInstanceOf(Promise)
    })

    it('ignores other requests and invalid positions, which the runtime handler does not answer either', () => {
        const { handler } = setup()
        const runtime = createRuntimeRequestHandler({ frames: fakeFrameContext(), extensionId: 'ext', settings: { load: () => Promise.resolve(TEST_SETTINGS), save: () => Promise.resolve(), reset: () => Promise.resolve(), subscribe: () => () => undefined }, openOptionsPage: () => Promise.resolve() })
        expect(runtime.handle(request(), content())).toBeUndefined()
        for (const bad of [{ version: 1, type: 'site-policy.get' }, request({ ...CORNER, x: { edge: 'left', offset: -1 } }), request({ x: { edge: 'right', offset: 10_001 }, y: CORNER.y }), { version: 1, type: 'quick-card.position.set' }, { ...request(), version: 2 }]) {
            expect(handler(bad, content()), JSON.stringify(bad)).toBeUndefined()
            expect(runtime.handle(bad, content()), JSON.stringify(bad)).toBeUndefined()
        }
    })

    it('writes a changed position once, leaves the settings and their revision alone, and skips an unchanged one', async () => {
        const { area, writes, handler } = setup()
        const settingsBefore = structuredClone(area.data[SETTINGS_STORAGE_KEY])
        expect(await handler(request(), content())).toEqual({ version: 1, type: 'ok' })
        expect(area.data[QUICK_CARD_POSITION_STORAGE_KEY]).toEqual({ version: 1, ...CORNER })
        expect(await handler(request(structuredClone(CORNER)), content('https://other.example/'))).toEqual({ version: 1, type: 'ok' })
        expect(writes).toEqual([[QUICK_CARD_POSITION_STORAGE_KEY]])
        expect(await handler(request({ ...CORNER, y: { edge: 'top', offset: 16 } }), content())).toEqual({ version: 1, type: 'ok' })
        expect(writes).toEqual([[QUICK_CARD_POSITION_STORAGE_KEY], [QUICK_CARD_POSITION_STORAGE_KEY]])
        expect(area.data[SETTINGS_STORAGE_KEY]).toEqual(settingsBefore)
        expect(await createChromeSettingsRepository(area).load()).toMatchObject({ revision: 7 })
    })

    it('replaces a corrupt stored value, reporting it without throwing', async () => {
        const { area, events, handler } = setup({ [QUICK_CARD_POSITION_STORAGE_KEY]: { version: 1, x: { edge: 'middle', offset: 3 } } })
        expect(await handler(request(), content())).toEqual({ version: 1, type: 'ok' })
        expect(area.data[QUICK_CARD_POSITION_STORAGE_KEY]).toEqual({ version: 1, ...CORNER })
        expect(events.map((event) => event.event)).toEqual(['invalid'])
    })

    it('reports a storage failure as STORAGE_FAILED and logs only the error name', async () => {
        const events: DiagnosticEvent[] = []
        const handler = createQuickCardHandler({ frames: fakeFrameContext(), extensionId: 'ext', repository: { load: () => Promise.resolve(undefined), save: () => Promise.reject(new Error('QUOTA https://private.example')) }, log: (event) => events.push(event) })
        const reply = await handler(request(), content())
        expect(reply).toMatchObject({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED' } } })
        expect(events).toEqual([{ event: 'quick-card.position-failed', detail: 'Error' }])
    })
})
