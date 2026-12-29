import type { AppearancePreferences, Locale, Theme } from '@limid/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import { createRuntimeRequestClient, failOpenSitePolicy, type SitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { QuickUiApi, QuickUiContent, QuickUiHandle, QuickUiOpenOptions } from '../quick-translation/quick-ui-api'
import { AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS, AUTO_OPEN_SETTLE_MS } from './auto-open'
import { mockNativeEditing } from '../../test-utils/native-editing'
import { createKernelController, type KernelController, type KernelControllerDeps } from './kernel-controller'
import { KERNEL_SELECTION_LIMIT } from './kernel-message-handler'
import type { SelectionDetectorOptions, SelectionGesture } from './selection-detector'
import { captureControlSelection, capturedControlSelection, captureSelection, selectionTriggerAnchor, type SelectionSnapshot } from './selection-snapshot'
import type { PageContextPreparation } from './page-context-api'

/**
 * The kernel's card session with a fake detector, a fake Quick UI and fake timers. Control selections use a
 * real textarea so the writeback handle is the production one.
 */
const OWN_HOSTS = ['limid-trigger', 'limid-quick-ui']
const POINTER: SelectionGesture = { source: 'pointer', changed: true, doubleClick: false, editable: false }

interface FakeCard { options: QuickUiOpenOptions; pinned: boolean; closed: boolean; updates: QuickUiContent[]; themes: Theme[]; locales: Locale[]; appearances: AppearancePreferences[]; contexts: boolean[]; activities: boolean[]; handle: QuickUiHandle }

let ctx: { isInvalid: boolean }
let alive = true
let detector: SelectionDetectorOptions | undefined
let detectorStops: number
let policy: SitePolicy
let path: string
let live: SelectionSnapshot | undefined
let cards: FakeCard[]
let shown: string[]
let hidden: number
let loads: { resolve: () => void }[]
let deferLoad: boolean
let deferMount: boolean
let mounts: (() => void)[]
let triggerAppearances: AppearancePreferences[]
let controller: KernelController

const api: QuickUiApi = {
    open: (options) => {
        const card: FakeCard = {
            options, pinned: options.pinned, closed: false, updates: [], themes: [], locales: [], appearances: [], contexts: [], activities: [],
            handle: {
                close: () => { if (card.closed) return; card.closed = true; options.onClose() },
                setPageActive: active => { card.activities.push(active) },
                setContextEnabled: enabled => { card.contexts.push(enabled) },
                setTheme: (theme) => { card.themes.push(theme) },
                setLocale: (locale) => { card.locales.push(locale) }, setAppearance: (appearance) => { card.appearances.push({ ...appearance }) },
                isPinned: () => !card.closed && card.pinned,
                isControlContent: () => !card.closed && (card.updates.at(-1) ?? card.options).control === true,
                update: (next) => { if (card.closed) return false; card.updates.push(next); return true },
            },
        }
        cards.push(card)
        return deferMount ? new Promise<QuickUiHandle>((resolve) => { mounts.push(() => resolve(card.handle)) }) : Promise.resolve(card.handle)
    },
}

function snapshot(text: string): SelectionSnapshot {
    return { text, rect: { left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 }, capturedAt: 1 }
}

/** A real, focused textarea selection; its snapshot carries the kernel-only field association. */
function controlSnapshot(value = 'Before hello world after', start = 7, end = 18): { snapshot: SelectionSnapshot; control: HTMLTextAreaElement } {
    const control = document.createElement('textarea')
    // jsdom has no layout; a live keyboard snapshot needs a visible control box.
    vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 300, 80))
    control.value = value
    document.body.append(control)
    control.focus()
    control.setSelectionRange(start, end)
    const captured = captureControlSelection(control, { ownHostTagNames: OWN_HOSTS, pointer: { x: 50, y: 50 } })
    if (!captured) throw new Error('no control snapshot')
    return { snapshot: captured, control }
}

async function create(next: Partial<SitePolicy> = {}, getSitePolicy?: () => Promise<SitePolicy>, context: Pick<KernelControllerDeps, 'requiresFrameContext' | 'canAutoOpen'> = {}): Promise<void> {
    policy = { ...failOpenSitePolicy(), ...next, card: { ...failOpenSitePolicy().card, ...next.card } }
    controller = createKernelController({
        ctx: ctx as unknown as ContentScriptContext,
        runtimeAlive: () => alive,
        ownHostTagNames: OWN_HOSTS,
        trigger: { show: (selection) => { shown.push(selection.text) }, hide: () => { hidden += 1 }, setAppearance: (_theme, _locale, appearance) => { triggerAppearances.push({ ...appearance }) } },
        loadQuickUi: () => deferLoad ? new Promise((resolve) => { loads.push({ resolve: () => resolve(api) }) }) : Promise.resolve(api),
        getSitePolicy: getSitePolicy ?? (() => Promise.resolve(structuredClone(policy))),
        readSelection: () => live,
        pathname: () => path,
        ...context,
        startDetector: (options) => { detector = options; return () => { detectorStops += 1; detector = undefined } },
    })
    await controller.refreshPolicy()
}

/** The detector reports a finished selection; the live selection follows it unless the test changes it. */
function select(selection: SelectionSnapshot, gesture: Partial<SelectionGesture> = {}): void {
    live = selection
    if (!detector) throw new Error('detector not running')
    detector.onSelection(selection, { ...POINTER, ...gesture })
}

async function settle(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
}

const openCards = (): FakeCard[] => cards.filter((card) => !card.closed)

const LARGE_APPEARANCE: AppearancePreferences = { fontSize: 'large', density: 'compact', accentColor: '#aa00ff' }
describe('current visual policy across lazy Quick mounts', () => {
    it('supplies the latest appearance after the bundle load and updates the existing card without new content', async () => {
        await create()
        deferLoad = true
        const opening = controller.openQuickUi(snapshot('Original selection.'))
        policy = { ...policy, appearance: { ...LARGE_APPEARANCE } }
        await controller.refreshPolicy()
        loads[0]!.resolve()
        await opening
        expect(cards[0]!.options.appearance).toEqual(LARGE_APPEARANCE)
        expect(cards[0]!.appearances).toEqual([LARGE_APPEARANCE])
        policy = { ...policy, appearance: { ...LARGE_APPEARANCE, accentColor: '#ffffff' } }
        await controller.refreshPolicy()
        expect(cards).toHaveLength(1)
        expect(cards[0]!.updates).toEqual([])
        expect(cards[0]!.appearances.at(-1)).toEqual(policy.appearance)
        expect(triggerAppearances.at(-1)).toEqual(policy.appearance)
    })
    it('reapplies the current values when an open returns after policy changed during its first positioning await', async () => {
        await create()
        deferMount = true
        const opening = controller.openQuickUi(snapshot('One.'))
        await settle(0)
        expect(cards[0]!.options.appearance).toEqual(failOpenSitePolicy().appearance)
        policy = { ...policy, appearance: { ...LARGE_APPEARANCE } }
        await controller.refreshPolicy()
        mounts[0]!()
        await opening
        expect(cards[0]!.appearances).toEqual([LARGE_APPEARANCE])
        expect(cards[0]!.updates).toEqual([])
        expect(cards[0]!.closed).toBe(false)
    })
    it('closes an older open without applying the current appearance to that retired handle', async () => {
        await create()
        deferMount = true
        const old = controller.openQuickUi(snapshot('Old.'))
        await settle(0)
        const current = controller.openQuickUi(snapshot('Current.'))
        await settle(0)
        policy = { ...policy, appearance: { ...LARGE_APPEARANCE } }
        await controller.refreshPolicy()
        mounts[0]!()
        await old
        expect(cards[0]!.closed).toBe(true)
        expect(cards[0]!.appearances).toEqual([])
        mounts[1]!()
        await current
        expect(openCards()).toEqual([cards[1]])
        expect(cards[1]!.appearances).toEqual([LARGE_APPEARANCE])
        expect(cards[1]!.options.selection.text).toBe('Current.')
    })
})

describe('latest theme on a live delayed handle', () => {
    it.each([['light', 'dark'], ['dark', 'light'], ['dark', 'system']] as const)('applies %s → %s after mount without replacing content or changing locale', async (initial, latest) => {
        await create({ theme: initial })
        deferMount = true
        const selection = snapshot('One unchanged task.')
        const opening = controller.openQuickUi(selection)
        await settle(0)
        expect(cards[0]!.options.theme).toBe(initial)
        policy = { ...policy, theme: latest, appearance: { ...LARGE_APPEARANCE } }
        await controller.refreshPolicy()
        expect(cards[0]!.themes).toEqual([])
        mounts[0]!()
        await opening
        expect(cards[0]!.themes).toEqual([latest])
        expect(cards[0]!.appearances).toEqual([LARGE_APPEARANCE])
        expect(cards[0]!.options.selection).toBe(selection)
        expect(cards[0]!.updates).toEqual([])
        expect(cards[0]!.locales).toEqual([])
        expect(openCards()).toEqual([cards[0]])
    })
    it('uses the latest theme after a bundle load and after changing away and back during mount', async () => {
        await create({ theme: 'dark' })
        deferLoad = true
        deferMount = true
        const opening = controller.openQuickUi(snapshot('Same task.'))
        policy = { ...policy, theme: 'system' }
        await controller.refreshPolicy()
        loads[0]!.resolve()
        await settle(0)
        expect(cards[0]!.options.theme).toBe('system')
        policy = { ...policy, theme: 'light' }
        await controller.refreshPolicy()
        policy = { ...policy, theme: 'system' }
        await controller.refreshPolicy()
        mounts[0]!()
        await opening
        expect(cards[0]!.themes).toEqual(['system'])
        expect(cards[0]!.updates).toEqual([])
    })
    it.each(['new-open', 'pagehide', 'path', 'disabled', 'invalid-context', 'dispose', 'self-close'] as const)('does not write the current theme into a handle retired by %s', async (reason) => {
        await create({ theme: 'light' })
        deferMount = true
        const old = controller.openQuickUi(snapshot('Old task.'))
        await settle(0)
        policy = { ...policy, theme: 'dark' }
        await controller.refreshPolicy()
        let current: Promise<void> | undefined
        if (reason === 'new-open') { current = controller.openQuickUi(snapshot('New task.')); await settle(0) }
        else if (reason === 'pagehide') controller.closeCards()
        else if (reason === 'path') { path = '/other'; controller.checkPath(); await settle(0) }
        else if (reason === 'disabled') { policy = { ...policy, enabled: false }; await controller.refreshPolicy() }
        else if (reason === 'invalid-context') ctx.isInvalid = true
        else if (reason === 'dispose') controller.dispose()
        else cards[0]!.handle.close()
        mounts[0]!()
        await old
        expect(cards[0]!.closed).toBe(true)
        expect(cards[0]!.themes).toEqual([])
        expect(cards[0]!.appearances).toEqual([])
        expect(cards[0]!.updates).toEqual([])
        if (current) {
            mounts[1]!()
            await current
            expect(cards[1]!.themes).toEqual(['dark'])
            expect(openCards()).toEqual([cards[1]])
        }
    })
    it('ignores a stale policy while the current mount adopts the latest accepted value', async () => {
        let release: ((value: SitePolicy) => void) | undefined
        let hold = false
        await create({ theme: 'light' }, () => hold ? new Promise(resolve => { release = resolve }) : Promise.resolve(structuredClone(policy)))
        deferMount = true
        const opening = controller.openQuickUi(snapshot('Current task.'))
        await settle(0)
        hold = true
        const stale = controller.refreshPolicy()
        hold = false
        policy = { ...policy, theme: 'system' }
        await controller.refreshPolicy()
        release!({ ...policy, theme: 'dark' })
        await stale
        mounts[0]!()
        await opening
        expect(cards[0]!.themes).toEqual(['system'])
        expect(cards[0]!.updates).toEqual([])
    })
})

beforeEach(() => {
    mockNativeEditing(document)
    vi.useFakeTimers()
    document.body.innerHTML = ''
    ctx = { isInvalid: false }
    alive = true
    detector = undefined
    detectorStops = 0
    path = '/docs/a'
    live = undefined
    cards = []
    shown = []
    hidden = 0
    loads = []
    deferLoad = false
    deferMount = false
    mounts = []
    triggerAppearances = []
})

afterEach(() => {
    controller.dispose()
    vi.useRealTimers()
    document.body.innerHTML = ''
})

describe('actual page settings client into Kernel', () => {
    it.each([['fontSize', 'Large'], ['density', 'dense'], ['accentColor', '#abcdef\n']])('rejects bad policy %s as a whole and supplies complete manual visual defaults', async (field, value) => {
        let raw: unknown = { ...failOpenSitePolicy(), enabled: false, autoOpen: true, appearance: { ...failOpenSitePolicy().appearance, [field]: value } }
        const runtime = createRuntimeRequestClient(async () => ({ version: 1, type: 'site-policy', payload: raw }))
        await create({}, () => runtime.getSitePolicy(path))
        expect(controller.isEnabled()).toBe(true)
        expect(triggerAppearances.at(-1)).toEqual({ fontSize: 'default', density: 'comfortable', accentColor: null })
        select(snapshot('Manual selection.'))
        await settle(1000)
        expect(cards).toHaveLength(0)
        await controller.openQuickUi()
        expect(cards[0]!.options.appearance).toEqual(failOpenSitePolicy().appearance)
        raw = { ...failOpenSitePolicy(), enabled: false, appearance: { fontSize: 'large', density: 'compact', accentColor: '#ffffff' } }
        await controller.refreshPolicy()
        expect(controller.isEnabled()).toBe(false)
        expect(cards[0]!.closed).toBe(true)
        expect(triggerAppearances.at(-1)).toEqual({ fontSize: 'large', density: 'compact', accentColor: '#ffffff' })
    })
    it.each(['incomplete', 'position', 'transport'])('uses the complete manual fail-open for %s and applies a later complete disabled policy', async (kind) => {
        let disabled = false
        const runtime = createRuntimeRequestClient(() => {
            if (disabled) return Promise.resolve({ version: 1, type: 'site-policy', payload: { ...failOpenSitePolicy(), enabled: false } })
            if (kind === 'transport') return Promise.reject(new Error('worker unavailable'))
            if (kind === 'incomplete') return Promise.resolve({ version: 1, type: 'site-policy', payload: { enabled: false, theme: 'dark', locale: 'zh-CN' } })
            return Promise.resolve({ version: 1, type: 'site-policy', payload: { ...failOpenSitePolicy(), theme: 'dark', locale: 'zh-CN', autoOpen: true, card: { layout: 'compact', startPinned: true, placement: 'remembered', position: { x: { edge: 'left', offset: 10001 }, y: { edge: 'top', offset: 0 } } } } })
        })
        await create({}, () => runtime.getSitePolicy(path))
        expect(controller.isEnabled()).toBe(true)
        expect(controller.inputControls()).toBe(true)
        select(snapshot('Manual selection.'))
        await settle(1000)
        expect(shown).toEqual(['Manual selection.'])
        expect(cards).toHaveLength(0)
        await controller.openQuickUi()
        expect(cards[0]!.options).toMatchObject({ theme: 'system', locale: 'en', layout: 'standard', pinned: false, placement: 'selection' })
        expect(cards[0]!.options).not.toHaveProperty('position')
        disabled = true
        await controller.refreshPolicy()
        expect(controller.isEnabled()).toBe(false)
        expect(openCards()).toEqual([])
        expect(detector).toBeUndefined()
    })
})

describe('translate on selection', () => {
    it('stays with the trigger while the switch is off', async () => {
        await create()
        select(snapshot('The quick brown fox.'))
        await settle(1_000)
        expect(shown).toEqual(['The quick brown fox.'])
        expect(cards).toHaveLength(0)
    })

    it('opens a fresh pointer selection once it has settled, without the trigger', async () => {
        await create({ autoOpen: true })
        select(snapshot('The quick brown fox.'))
        await settle(AUTO_OPEN_SETTLE_MS - 1)
        expect(cards).toHaveLength(0)
        await settle(1)
        expect(cards.map((card) => card.options.selection.text)).toEqual(['The quick brown fox.'])
        expect(shown).toEqual([])
        expect(hidden).toBeGreaterThan(0)
    })

    it.each<[string, Partial<SelectionGesture>, string]>([
        ['a keyboard selection', { source: 'keyboard' }, 'The quick brown fox.'],
        ['a click on the unchanged selection', { changed: false }, 'The quick brown fox.'],
        ['an editable region', { editable: true }, 'The quick brown fox.'],
        ['punctuation only', {}, '—…!?'],
        ['a selection over the limit', {}, 'a'.repeat(2_001)],
    ])('shows the trigger instead for %s', async (_, gesture, text) => {
        await create({ autoOpen: true })
        select(snapshot(text), gesture)
        await settle(1_000)
        expect(shown).toEqual([text])
        expect(cards).toHaveLength(0)
    })

    it('shows the trigger for a text control selection', async () => {
        await create({ autoOpen: true })
        select(controlSnapshot().snapshot)
        await settle(1_000)
        expect(shown).toEqual(['hello world'])
        expect(cards).toHaveLength(0)
    })

    it.each<[string, () => void]>([
        ['a press on the page', () => detector?.onPress?.(true)],
        ['the selection collapsing or the viewport moving', () => detector?.onClear()],
        ['a selection the trigger handles', () => select(snapshot('Another one.'), { source: 'keyboard' })],
        ['a trigger click or the command', () => { void controller.openQuickUi(snapshot('Another one.')) }],
    ])('gives up the wait on %s', async (_, interrupt) => {
        await create({ autoOpen: true })
        select(snapshot('The quick brown fox.'))
        await settle(100)
        interrupt()
        await settle(1_000)
        expect(cards.filter((card) => card.options.selection.text === 'The quick brown fox.')).toHaveLength(0)
    })

    it('opens once for a triple click within the double-click wait, with the paragraph', async () => {
        await create({ autoOpen: true })
        select(snapshot('quick'), { doubleClick: true })
        await settle(AUTO_OPEN_SETTLE_MS)
        expect(cards).toHaveLength(0)
        // The third click: a press, then the paragraph selection.
        detector?.onPress?.(true)
        select(snapshot('The quick brown fox jumps over the lazy dog.'))
        await settle(AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS * 2)
        expect(cards.map((card) => card.options.selection.text)).toEqual(['The quick brown fox jumps over the lazy dog.'])
    })

    it('gives the selection its trigger back when a secondary press (context menu, middle click) interrupts the wait', async () => {
        await create({ autoOpen: true })
        select(snapshot('The quick brown fox.'))
        expect(shown).toEqual([])
        detector?.onPress?.(false)
        expect(shown).toEqual(['The quick brown fox.'])
        await settle(1_000)
        expect(cards).toHaveLength(0)
        // Without a pending selection, a secondary press shows nothing.
        detector?.onPress?.(false)
        expect(shown).toEqual(['The quick brown fox.'])
    })

    it('opens a lone double click after the longer wait', async () => {
        await create({ autoOpen: true })
        select(snapshot('quick'), { doubleClick: true })
        await settle(AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS - 1)
        expect(cards).toHaveLength(0)
        await settle(1)
        expect(cards).toHaveLength(1)
    })

    it('re-reads the selection at the deadline and gives up when it changed', async () => {
        await create({ autoOpen: true })
        select(snapshot('The quick brown fox.'))
        live = snapshot('Something else.')
        await settle(1_000)
        live = undefined
        select(snapshot('The quick brown fox.'))
        live = undefined
        await settle(1_000)
        expect(cards).toHaveLength(0)
    })

    it('stops waiting when a policy refresh turns the switch off or the page off', async () => {
        await create({ autoOpen: true })
        select(snapshot('The quick brown fox.'))
        policy = { ...policy, autoOpen: false }
        await controller.refreshPolicy()
        await settle(1_000)
        policy = { ...policy, autoOpen: true }
        await controller.refreshPolicy()
        select(snapshot('The quick brown fox.'))
        policy = { ...policy, enabled: false }
        await controller.refreshPolicy()
        await settle(1_000)
        expect(cards).toHaveLength(0)
        expect(detector).toBeUndefined()
    })
})

describe('pinned cards', () => {
    it('opens with the page preferences and refreshes a pinned card in place with a fresh writeback handle', async () => {
        await create({ card: { layout: 'compact', startPinned: true, placement: 'remembered', position: { x: { edge: 'right', offset: 8 }, y: { edge: 'bottom', offset: 8 } } } })
        const first = controlSnapshot()
        await controller.openQuickUi(first.snapshot)
        expect(cards).toHaveLength(1)
        const card = cards[0]!
        expect(card.options).toMatchObject({ layout: 'compact', pinned: true, placement: 'remembered', position: { x: { edge: 'right', offset: 8 }, y: { edge: 'bottom', offset: 8 } }, control: true })
        const oldReplace = card.options.writeback?.replace
        expect(oldReplace).toBeTypeOf('function')
        await controller.openQuickUi(snapshot('Next page sentence.'))
        expect(cards).toHaveLength(1)
        // A page selection gets its own writer for whatever editable caret the page has.
        expect(card.updates).toMatchObject([{ selection: snapshot('Next page sentence.') }])
        expect(card.updates[0]).not.toHaveProperty('control')
        expect(card.updates[0]?.writeback).toBeDefined()
        expect(card.updates[0]?.writeback).not.toBe(card.options.writeback)
        // The handle for the old field is revoked, so its result can never land in the field.
        await expect(oldReplace!('result')).resolves.toEqual({ ok: false, reason: 'unavailable' })
        expect(first.control.value).toBe('Before hello world after')
        const second = controlSnapshot('Another field value', 8, 13)
        await controller.openQuickUi(second.snapshot)
        expect(card.updates.at(-1)?.writeback?.replace).toBeTypeOf('function')
    })

    it('opens a new card once the refreshed pinned card was closed, and ignores the late close of a replaced card', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        await controller.openQuickUi(snapshot('One.'))
        await controller.openQuickUi(snapshot('Two.'))
        cards[0]!.handle.close()
        await controller.openQuickUi(snapshot('Three.'))
        expect(cards.map((card) => card.options.selection.text)).toEqual(['One.', 'Three.'])
        expect(openCards()).toHaveLength(1)
        // An unpinned card is replaced by a new one; a late close notice from the old one does not lose the new one.
        cards[1]!.pinned = false
        await controller.openQuickUi(snapshot('Four.'))
        expect(cards.map((card) => card.closed)).toEqual([true, true, false])
        cards[1]!.options.onClose()
        await controller.openQuickUi(snapshot('Five.'))
        expect(cards).toHaveLength(3)
        expect(cards[2]!.updates.map((update) => update.selection.text)).toEqual(['Five.'])
    })

    it('keeps one card when a slower open finishes after a newer one, pinned by default or not', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        deferLoad = true
        const slow = controller.openQuickUi(snapshot('Slow.'))
        const fast = controller.openQuickUi(snapshot('Fast.'))
        loads[1]!.resolve()
        await fast
        loads[0]!.resolve()
        await slow
        expect(openCards().map((card) => card.options.selection.text)).toEqual(['Fast.'])
    })
})

describe('over-long selections', () => {
    it('cuts the card text at the limit and offers no writeback, while the original still identifies the field', async () => {
        await create()
        const huge = '😀'.repeat(KERNEL_SELECTION_LIMIT + 3)
        await controller.openQuickUi(snapshot(huge))
        const options = cards[0]!.options
        expect(Array.from(options.selection.text)).toHaveLength(KERNEL_SELECTION_LIMIT)
        expect(options.truncated).toBe(true)

        const long = controlSnapshot('x'.repeat(KERNEL_SELECTION_LIMIT + 10), 0, KERNEL_SELECTION_LIMIT + 10)
        await controller.openQuickUi(long.snapshot)
        const control = cards[1]!.options
        expect(control.truncated).toBe(true)
        expect(control.writeback).toBeUndefined()
        // Still a text control selection, so the card stays standard even without a writeback target.
        expect(control.control).toBe(true)
        expect(capturedControlSelection(control.selection)).toBeUndefined()
        // Turning text-control selections off still finds and closes the card through the original snapshot.
        policy = { ...policy, inputControls: false }
        await controller.refreshPolicy()
        expect(openCards()).toHaveLength(0)
    })

    it('keeps short selections whole', async () => {
        await create()
        await controller.openQuickUi(snapshot('Short.'))
        expect(cards[0]!.options).not.toHaveProperty('truncated')
        expect(cards[0]!.options.selection.text).toBe('Short.')
    })
})

describe('navigation, exclusion and invalidation', () => {
    it('closes a cached control view when input detection is turned off even though the latest Kernel capture was webpage text', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        const original = controlSnapshot()
        await controller.openQuickUi(original.snapshot)
        await controller.openQuickUi(snapshot('Latest webpage source'))
        const card = cards[0]!
        // A local Quick Back changed only its visible metadata; it never hands the old DOM association back.
        card.handle.isControlContent = () => true
        detector?.onClear()
        policy = { ...policy, inputControls: false }
        await controller.refreshPolicy()
        expect(card.closed).toBe(true)
        expect(original.control.value).toBe('Before hello world after')
        expect(controller.inputControls()).toBe(false)
    })
    it('keeps a pinned card across an SPA path change, revokes its handle, and closes it on an excluded path', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        const { snapshot: selection } = controlSnapshot()
        await controller.openQuickUi(selection)
        const card = cards[0]!
        path = '/docs/b'
        expect(controller.checkPath()).toBe(true)
        expect(detector).toBeUndefined()
        expect(controller.isEnabled()).toBe(false)
        await expect(card.options.writeback!.replace('result')).resolves.toEqual({ ok: false, reason: 'unavailable' })
        await vi.advanceTimersByTimeAsync(0)
        expect(card.closed).toBe(false)
        expect(detector).toBeDefined()
        expect(controller.isEnabled()).toBe(true)
        // The next selection uses the new path; the kept card refreshes in place.
        await controller.openQuickUi(snapshot('New path text.'))
        expect(card.updates).toHaveLength(1)
        policy = { ...policy, enabled: false }
        path = '/private'
        controller.checkPath()
        await vi.advanceTimersByTimeAsync(0)
        expect(card.closed).toBe(true)
        expect(detector).toBeUndefined()
    })

    it('starts over with the same policy when the page replaced its content, and closes a pinned card that went with it', async () => {
        const answers = vi.fn(() => Promise.resolve(structuredClone(policy)))
        await create({ card: { ...failOpenSitePolicy().card, startPinned: true } }, answers)
        select(snapshot('Old content.')); await controller.openQuickUi(); await settle(0)
        expect(openCards()).toHaveLength(1)
        const before = detector
        controller.restart()
        expect(openCards()).toHaveLength(0); expect(detectorStops).toBe(1); expect(detector).toBeDefined(); expect(detector).not.toBe(before)
        expect(answers).toHaveBeenCalledOnce()
        select(snapshot('New content.')); expect(shown.at(-1)).toBe('New content.')
        await controller.openQuickUi(); await settle(0)
        expect(cards).toHaveLength(2); expect(cards[0]!.updates).toHaveLength(0); expect(openCards()[0]!.options.selection.text).toBe('New content.')
    })

    it('does not start listening on a page that is off when its content is replaced', async () => {
        await create({ enabled: false })
        controller.restart()
        expect(detector).toBeUndefined()
    })

    it('closes an unpinned card and drops a pending automatic open on an SPA path change', async () => {
        await create({ autoOpen: true })
        await controller.openQuickUi(snapshot('Open card.'))
        select(snapshot('Waiting selection.'))
        path = '/docs/b'
        controller.checkPath()
        expect(cards[0]!.closed).toBe(true)
        await settle(1_000)
        expect(cards).toHaveLength(1)
    })

    it('closes every card, pinned ones too, on exclusion or pause, page hide and invalidation', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        await controller.openQuickUi(snapshot('One.'))
        policy = { ...policy, enabled: false }
        await controller.refreshPolicy()
        expect(cards[0]!.closed).toBe(true)
        policy = { ...policy, enabled: true }
        await controller.refreshPolicy()
        await controller.openQuickUi(snapshot('Two.'))
        controller.closeCards()
        expect(cards[1]!.closed).toBe(true)
        expect(controller.isEnabled()).toBe(false)
        controller.setPageActive(true)
        await controller.refreshPolicy()
        await controller.openQuickUi(snapshot('Three.'))
        controller.dispose()
        expect(cards[2]!.closed).toBe(true)
        expect(detector).toBeUndefined()
        expect(detectorStops).toBe(3)
        ctx.isInvalid = true
        await controller.openQuickUi(snapshot('Four.'))
        expect(cards).toHaveLength(3)
    })

    it('answers an open card after the extension is gone before it closes that card', async () => {
        await create()
        await controller.openQuickUi(snapshot('One.'))
        const { writeback } = cards[0]!.options
        // As in WXT: reading the flag retires the context, which closes every card on the spot.
        const notifyInvalidated = (): void => { controller.dispose() }
        Object.defineProperties(ctx, { notifyInvalidated: { value: notifyInvalidated }, isInvalid: { get: () => { if (!alive) notifyInvalidated(); return !alive } } })
        alive = false
        expect(writeback!.available()).toBe(false)
        expect(cards[0]!.closed).toBe(false)
        await Promise.resolve()
        expect(cards[0]!.closed).toBe(true)
    })

    it('forwards theme and language to an open card, and card preferences only to the next one', async () => {
        await create()
        await controller.openQuickUi(snapshot('One.'))
        policy = { ...policy, theme: 'dark', locale: 'zh-CN', card: { layout: 'compact', startPinned: true, placement: 'remembered' } }
        await controller.refreshPolicy()
        expect(cards[0]!.themes).toEqual(['system', 'dark'])
        expect(cards[0]!.locales).toEqual(['zh-CN'])
        expect(cards[0]!.pinned).toBe(false)
        await controller.openQuickUi(snapshot('Two.'))
        expect(cards[1]!.options).toMatchObject({ theme: 'dark', locale: 'zh-CN', layout: 'compact', pinned: true, placement: 'remembered' })
    })
})


describe('child context lifecycle', () => {
    it.each([false, true])('keeps the same opened card with pin=%s through blur and return, cancels auto intent, and never calls context retirement', async pinned => {
        await create({ autoOpen: true, card: { layout: 'standard', startPinned: pinned, placement: 'selection' } })
        await controller.openQuickUi(snapshot('Explicit current task'))
        const card = cards[0]!, original = card.handle
        select(snapshot('Pending automatic task'))
        controller.blur(); await settle(1000)
        expect(card.closed).toBe(false); expect(card.handle).toBe(original); expect(card.contexts).toEqual([]); expect(cards).toHaveLength(1)
        controller.setPageActive(true); await settle(1000)
        expect(card.activities.at(-1)).toBe(true); expect(card.updates).toEqual([]); expect(cards).toHaveLength(1)
        expect(shown).not.toContain('Pending automatic task')
        controller.closeCards(); expect(card.closed).toBe(true); expect(controller.isEnabled()).toBe(false)
    })
    it('refuses writes while inactive, then writes at the live caret after return, even after the field changed', async () => {
        await create()
        const source = controlSnapshot(); await controller.openQuickUi(source.snapshot)
        const capability = cards[0]!.options.writeback!
        controller.blur()
        expect((await capability.replace('should not write')).ok).toBe(false); expect(source.control.value).toBe('Before hello world after')
        controller.setPageActive(true)
        expect((await capability.replace('new result')).ok).toBe(true); expect(source.control.value).toBe('Before new result after')
        const next = controlSnapshot(); await controller.openQuickUi(next.snapshot)
        const stale = cards.at(-1)!.options.writeback!
        controller.blur(); next.control.value = 'Changed while inactive'; controller.setPageActive(true)
        expect(next.control.selectionStart).toBe('Changed while inactive'.length)
        expect((await stale.replace('appended')).ok).toBe(true); expect(next.control.value).toBe('Changed while inactiveappended')
    })
    it('keeps an unproved child disabled when a Worker read fails', async () => {
        await create({}, async () => { throw new Error('worker unavailable') }, { requiresFrameContext: true })
        expect(controller.isEnabled()).toBe(false)
        expect(detector).toBeUndefined()
        await controller.openQuickUi(snapshot('old selection'))
        expect(cards).toEqual([])
    })
    it.each(['blur', 'focus-lost-at-deadline'] as const)('cancels automatic selection when %s without opening or reading another frame', async kind => {
        let focused = true
        await create({ autoOpen: true }, undefined, { canAutoOpen: () => focused })
        select(snapshot('pending automatic text'))
        if (kind === 'blur') controller.blur()
        else focused = false
        await settle(1000)
        expect(cards).toEqual([])
    })
    it('retires a lazy mount on blur while leaving already opened cards to their own lifecycle', async () => {
        await create()
        deferLoad = true
        const opening = controller.openQuickUi(snapshot('pending lazy source'))
        controller.blur()
        loads[0]!.resolve()
        await opening
        expect(cards).toEqual([])
        deferLoad = false
        controller.setPageActive(true)
        await controller.openQuickUi(snapshot('explicit source'))
        controller.blur()
        expect(cards[0]!.closed).toBe(false)
    })
    it('suspends a pinned control immediately, keeps its result and never revives the original writeback', async () => {
        let read = 0
        let release!: (policy: SitePolicy) => void
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } }, () => ++read === 1 ? Promise.resolve(policy) : new Promise(resolve => { release = resolve }), { requiresFrameContext: true })
        const field = controlSnapshot()
        await controller.openQuickUi(field.snapshot)
        const card = cards[0]!
        controller.refreshContext()
        expect(controller.isEnabled()).toBe(false)
        expect(detector).toBeUndefined()
        expect(card.closed).toBe(false)
        expect(card.contexts).toEqual([false])
        await expect(card.options.writeback!.replace('new result')).resolves.toEqual({ ok: false, reason: 'unavailable' })
        release({ ...policy, enabled: true })
        await settle(0)
        expect(card.contexts).toEqual([false, true])
        expect(controller.isEnabled()).toBe(true)
        expect(card.updates).toEqual([])
        expect(cards).toHaveLength(1)
        await expect(card.options.writeback!.replace('new result')).resolves.toEqual({ ok: false, reason: 'unavailable' })
        expect(field.control.value).toBe('Before hello world after')
    })
    it('keeps a pinned historical result on ancestor disable but closes an unpinned one and drops pending auto-open', async () => {
        await create({ autoOpen: true, card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        await controller.openQuickUi(snapshot('result retained'))
        select(snapshot('old timer'))
        policy = { ...policy, enabled: false }
        controller.refreshContext()
        await settle(1000)
        expect(cards).toHaveLength(1)
        expect(cards[0]!.closed).toBe(false)
        expect(controller.isEnabled()).toBe(false)
        expect(cards[0]!.contexts).toEqual([false])
        cards[0]!.pinned = false
        controller.refreshContext()
        expect(cards[0]!.closed).toBe(true)
    })
    it('does not suspend or reset an unchanged visual/Settings refresh', async () => {
        await create({ card: { layout: 'standard', startPinned: true, placement: 'selection' } })
        await controller.openQuickUi(snapshot('original'))
        policy = { ...policy, theme: 'dark' }
        await controller.refreshPolicy()
        expect(cards[0]!.contexts).toEqual([])
        expect(cards[0]!.updates).toEqual([])
    })
})

describe('manual trigger reads the latest live document selection', () => {
    it('reuses a pointer snapshot by page source geometry while taking fresh context proof at click time', async () => {
        await create()
        document.body.innerHTML = '<p>The bank helps families.</p>'
        const node = document.querySelector('p')!.firstChild!, range = document.createRange()
        range.setStart(node, 4); range.setEnd(node, 8)
        Object.assign(range, { getClientRects: () => [new DOMRect(40, 60, 35, 20)], getBoundingClientRect: () => new DOMRect(40, 60, 35, 20) })
        const selection = document.getSelection()!
        selection.removeAllRanges(); selection.addRange(range)
        const offered = captureSelection(selection, { ownHostTagNames: OWN_HOSTS, pointer: { x: 180.25, y: 90.5 } })!
        select(offered)
        live = captureSelection(selection, { ownHostTagNames: OWN_HOSTS })
        await controller.openQuickUi()
        expect(cards[0]!.options.selection).toBe(offered)
        expect(cards[0]!.options.selection.rect).toEqual({ left: 40, top: 60, right: 75, bottom: 80, width: 35, height: 20 })
        expect(selectionTriggerAnchor(offered).left).toBe(180.25)
        expect(Object.keys(cards[0]!.options.selection).sort()).toEqual(['capturedAt', 'rect', 'text'])
        const context = cards[0]!.options.pageContext?.prepare() as PageContextPreparation
        expect(context.text).toBe('The bank helps families.')
        expect(context.confirm()).toEqual({ text: 'The bank helps families.', contextualLookup: { start: 4, end: 8 } })
    })

    it('uses fresh source geometry when the same text moved instead of reusing its old release', async () => {
        await create()
        const selection = { isCollapsed: false, rangeCount: 1, toString: () => 'bank', anchorNode: document.body, focusNode: document.body,
            getRangeAt: () => ({ getClientRects: () => [new DOMRect(40, 60, 35, 20)], getBoundingClientRect: () => new DOMRect(40, 60, 35, 20) }) } as unknown as Selection
        const offered = captureSelection(selection, { ownHostTagNames: OWN_HOSTS, pointer: { x: 180, y: 90 } })!
        select(offered)
        live = { ...offered, rect: { ...offered.rect, left: 80, right: 115 } }
        await controller.openQuickUi()
        expect(cards[0]!.options.selection).toBe(live)
        expect(selectionTriggerAnchor(cards[0]!.options.selection)).toBe(live.rect)
    })

    it('captures the final keyboard range when an earlier detector callback still offers a prefix', async () => {
        await create()
        const field = controlSnapshot('Before hello world after', 7, 9)
        select(field.snapshot, { source: 'keyboard' })
        field.control.setSelectionRange(7, 18)
        live = captureControlSelection(field.control, { ownHostTagNames: OWN_HOSTS })
        await controller.openQuickUi()
        expect(cards[0]?.options.selection.text).toBe('hello world')
        expect(capturedControlSelection(cards[0]!.options.selection)?.end).toBe(18)
        expect(await cards[0]!.options.writeback?.replace('new text')).toEqual({ ok: true })
        expect(field.control.value).toBe('Before new text after')
    })
    it('preserves a pointer anchor only when the actual control, full value and range still match', async () => {
        await create()
        const field = controlSnapshot()
        select(field.snapshot)
        live = captureControlSelection(field.control, { ownHostTagNames: OWN_HOSTS })
        await controller.openQuickUi()
        expect(cards[0]?.options.selection).toBe(field.snapshot)
    })
    it('takes the current occurrence when identical selected words move to another range', async () => {
        await create()
        const field = controlSnapshot('hello hello', 0, 5)
        select(field.snapshot)
        field.control.setSelectionRange(6, 11)
        live = captureControlSelection(field.control, { ownHostTagNames: OWN_HOSTS })
        await controller.openQuickUi()
        expect(capturedControlSelection(cards[0]!.options.selection)?.start).toBe(6)
        expect(await cards[0]!.options.writeback?.replace('new')).toEqual({ ok: true })
        expect(field.control.value).toBe('hello new')
    })
    it('does not fall back to an old offered source after the live selection is cleared', async () => {
        await create()
        select(snapshot('Old offered text'))
        live = undefined
        const before = hidden
        await controller.openQuickUi()
        expect(cards).toEqual([])
        expect(hidden).toBeGreaterThan(before)
    })
})

describe('Kernel webpage source ownership across late mounts and policy changes', () => {
    const prepare = (index: number): PageContextPreparation => {
        const result = cards[index]!.options.pageContext?.prepare()
        expect(typeof result).toBe('object'); return result as PageContextPreparation
    }
    it('forwards only the captured short word by default and revokes preparation on close', async () => {
        await create(); const field = controlSnapshot('The bank and bank.', 13, 17); select(field.snapshot)
        await controller.openQuickUi()
        expect(cards[0]!.options.selection.text).toBe('bank')
        expect(Object.keys(cards[0]!.options.selection).sort()).toEqual(['capturedAt', 'rect', 'text'])
        const current = prepare(0); expect(current.text).toBe('The bank and bank.')
        controller.closeCards(); expect(current.confirm()).toBe('changed'); expect(cards[0]!.options.pageContext?.prepare()).toBe('changed')
        expect(capturedControlSelection(field.snapshot)?.value).toBe('The bank and bank.')
    })
    it('late older open releases only itself after the newer card has adopted its own source', async () => {
        await create(); deferMount = true
        const first = controlSnapshot('First bank context.', 6, 10); select(first.snapshot)
        const older = controller.openQuickUi(); await Promise.resolve()
        const original = cards[0]!.options.pageContext!
        const next = controlSnapshot('Second bank context.', 7, 11); select(next.snapshot)
        const newer = controller.openQuickUi(); await Promise.resolve()
        mounts[1]!(); await newer; mounts[0]!(); await older
        expect(original.prepare()).toBe('changed'); expect(cards[0]!.closed).toBe(true)
        const current = prepare(1); expect(current.text).toBe('Second bank context.'); expect(current.current()).toBe(true)
        expect(current.confirm()).toEqual({ text: 'Second bank context.', contextualLookup: { start: 7, end: 11 } })
    })
    it('visual policy refresh does not read the old control, while input policy retirement invalidates its preparation', async () => {
        await create(); const field = controlSnapshot('The bank and bank.', 4, 8); select(field.snapshot); await controller.openQuickUi()
        const current = prepare(0), reads = vi.spyOn(field.control, 'value', 'get')
        policy = { ...policy, theme: 'dark', locale: 'zh-CN' }; await controller.refreshPolicy()
        expect(current.current()).toBe(true); expect(reads).not.toHaveBeenCalled()
        policy = { ...policy, inputControls: false }; await controller.refreshPolicy()
        expect(current.confirm()).toBe('changed'); expect(reads).not.toHaveBeenCalled()
    })
})
