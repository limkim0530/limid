import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import type * as PositionNearRect from '../selection/position-near-rect'
import { createQuickUiApi } from './mount-quick-ui'
import type * as Shell from './QuickCardShell'
import type { QuickUiHandle } from './quick-ui-api'

/**
 * A card whose title bar itself fails to render (the outer boundary): only the closable minimal card remains, so
 * it must stop acting as pinned. Otherwise every later selection would be handed to a card that cannot show it,
 * and clicks elsewhere would never close it.
 */
vi.mock('./QuickCardShell', async (importOriginal) => ({
    ...await importOriginal<typeof Shell>(),
    QuickCardShell: () => { throw new Error('title bar failed') },
}))

vi.mock('../selection/position-near-rect', async (importOriginal) => ({
    ...await importOriginal<typeof PositionNearRect>(),
    positionNearRect: () => Promise.resolve({ x: 100, y: 120 }),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
    createShadowRootUi: (_ctx: unknown, options: { name: string; onMount: (container: HTMLElement) => unknown; onRemove?: (mounted: unknown) => void }) => {
        const host = document.createElement(options.name)
        const shadow = host.attachShadow({ mode: 'open' })
        const container = document.createElement('div')
        shadow.append(container)
        let mounted: unknown
        return Promise.resolve({
            shadowHost: host, shadow, uiContainer: container,
            mount: () => { document.body.append(host); mounted = options.onMount(container) },
            remove: () => { options.onRemove?.(mounted); host.remove(); mounted = undefined },
            get mounted() { return mounted },
        })
    },
}))

vi.mock('../../platform/chrome/runtime/settings-notifications', () => ({ subscribeSettingsProjection: () => () => undefined, subscribeVocabularyChanges: () => () => undefined }))

let handle: QuickUiHandle
let closes: number

beforeEach(() => {
    Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true,
        ResizeObserver: class { observe(): void { /* layout is not simulated */ } disconnect(): void { /* nothing observed */ } },
        chrome: { runtime: { sendMessage: () => Promise.resolve(undefined), connect: () => ({ postMessage: () => undefined, disconnect: () => undefined, onMessage: { addListener: () => undefined, removeListener: () => undefined }, onDisconnect: { addListener: () => undefined, removeListener: () => undefined } }) } },
    })
    closes = 0
})

afterEach(async () => {
    await act(async () => { handle.close() })
    document.body.innerHTML = ''
})

describe('a pinned card whose title bar failed', () => {
    it('shows the closable minimal card, is no longer pinned, refuses selections and closes on an outside press', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const ctx = { isInvalid: false, onInvalidated: () => () => undefined } as unknown as ContentScriptContext
        await act(async () => {
            handle = await createQuickUiApi().open({
                ctx, selection: { text: 'Pinned.', rect: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 }, capturedAt: 1 },
                theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, layout: 'standard', pinned: true, placement: 'selection', onClose: () => { closes += 1 },
            })
        })
        const shadow = document.querySelector('limid-quick-ui')!.shadowRoot!
        expect(shadow.querySelector('.ai-card')?.textContent).toContain('The card could not be displayed.')
        expect(handle.isPinned()).toBe(false)
        expect(handle.update({ selection: { text: 'Next.', rect: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 }, capturedAt: 2 } })).toBe(false)
        const press = new MouseEvent('pointerdown', { bubbles: true, composed: true })
        await act(async () => { document.body.dispatchEvent(press) })
        expect(closes).toBe(1)
        errors.mockRestore()
    })
})
