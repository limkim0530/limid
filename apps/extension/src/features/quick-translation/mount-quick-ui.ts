import type { AppearancePreferences, Locale, QuickCardLayout } from '@limid/contracts'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root'
import { createFailureReport } from '../../platform/chrome/runtime/report-failure'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { createQuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import { subscribeSettingsProjection, subscribeVocabularyChanges } from '../../platform/chrome/runtime/settings-notifications'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { createTranslationPortClient, TRANSLATION_PORT_NAME, type TranslationPortClient } from '../../platform/chrome/runtime/translation-port-client'
import { createWebSpeechSynthesizer } from '../../platform/web-speech/web-speech-synthesizer'
import { isControlClick } from '../../ui/control-click'
import { applyTheme } from '../appearance/apply-theme'
import { applyAppearance } from '../appearance/apply-appearance'
import { ErrorBoundary } from '../errors/ErrorBoundary'
import { LocaleProvider } from '../../i18n/react'
import { applyHostPosition, positionNearRect } from '../selection/position-near-rect'
import { anchorFromRect, clampToViewport, placeFromAnchor, type CardPoint } from './card-position'
import { QUICK_UI_HOST_TAG, type QuickUiApi } from './quick-ui-api'
import quickUiCss from './quick-translation.css?inline'
import { QuickCardFallback, QuickContentFallback } from './QuickCardFallback'
import { QuickCardShell, type CardMover } from './QuickCardShell'
import { QuickTranslationRoot } from './QuickTranslationRoot'
import { createQuickDisplayStore } from './quick-display-store'
import { createQuickNavigationSession } from './quick-navigation-session'
import { installSideButtonNavigation, navigationShortcut } from '../session-navigation/navigation-events'
import { createQuickPageActivity } from './quick-page-activity'
import { observeInputModality } from '../../ui/input-modality'
import { connectCardSizing } from './load-card-sizing-ui'

const reportFailure = createFailureReport('card')
const EDITABLE_INPUT_TYPES: readonly string[] = ['text', 'search', 'url', 'tel']

/** The press lands in a field the user can type into: a writable text control or a contenteditable region. */
function pressesEditable(event: Event): boolean {
    const origin = event.composedPath()[0]
    if (origin instanceof HTMLTextAreaElement || origin instanceof HTMLInputElement) {
        return !origin.readOnly && !origin.disabled && (origin instanceof HTMLTextAreaElement || EDITABLE_INPUT_TYPES.includes(origin.type))
    }
    return origin instanceof HTMLElement && origin.isContentEditable
}

export function createQuickUiApi(): QuickUiApi {
    return {
        async open({ ctx, selection, writeback, pageContext, truncated, control, theme, locale, appearance, layout, pinned: startPinned, placement, position, onClose }) {
            const connectTranslation = (): TranslationPortClient => createTranslationPortClient({
                connect: () => chrome.runtime.connect({ name: TRANSLATION_PORT_NAME }),
            })
            const runtime = createRuntimeRequestClient((message) => chrome.runtime.sendMessage(message))
            // Reads aloud through the host page's own speech engine; no worker round trip.
            const speech = createWebSpeechSynthesizer()
            const workbench = createWorkbenchClient((message) => chrome.runtime.sendMessage(message))
            const vocabulary = createQuickVocabularyClient((message) => chrome.runtime.sendMessage(message), { subscribe: subscribeVocabularyChanges })

            const display = createQuickDisplayStore()
            const activity = createQuickPageActivity(document.visibilityState !== 'hidden' && document.hasFocus())
            let stopDisplay = (): void => undefined
            let stopSideButtons = (): void => undefined
            let stopModality = (): void => undefined
            let navigationFocus = 0
            // The stable shell owns the stack. Only a new activation gets a new Root and client.
            const session = createQuickNavigationSession({ selection, ...(writeback ? { writeback } : {}), ...(pageContext ? { pageContext } : {}), ...(truncated === undefined ? {} : { truncated }), ...(control === undefined ? {} : { control }) }, (change) => {
                if (closed) return
                clearMove()
                if (content.task !== session.getActivation()) {
                    content.translation.dispose()
                    content = { task: session.getActivation(), translation: connectTranslation() }
                }
                if (change === 'navigation') { navigationFocus += 1; hold() }
                render()
            })
            let content = { task: session.getActivation(), translation: connectTranslation() }
            let pinned = startPinned
            // A shell that failed to render shows only a closable card: it no longer holds itself open or takes selections.
            let shellFailed = false
            const holdsOpen = (): boolean => pinned && !shellFailed
            let expanded = false
            // Bumped when the focused content is replaced, so focus stays in the card on its title bar handle.
            let focusRequest = 0
            // Replaced once the card is listening; a closed card must not keep itself reachable from the context.
            let stopInvalidated = (): void => undefined
            let root: Root | undefined
            let resize: ResizeObserver | undefined
            let closed = false
            const isActive = (): boolean => !closed && activity.getSnapshot().active
            let currentLocale: Locale = locale
            let currentAppearance: AppearancePreferences = { ...appearance }
            // Near the selection, at the remembered anchor, or held where a drag or an in-place refresh left it.
            let mode: 'selection' | 'anchor' | 'held' = placement === 'remembered' && position ? 'anchor' : 'selection'
            let point: CardPoint = { x: -10_000, y: -10_000 }
            let positionToken = 0
            let drag: { pointerId: number; dx: number; dy: number; moved: boolean; handle: HTMLElement } | undefined
            let nudgeTimer: ReturnType<typeof setTimeout> | undefined

            // Text control selections keep the standard card: switching the action and replacing are their main operations.
            const canToggleLayout = (): boolean => layout === 'compact' && !session.isControlContent() && !content.task.entry.contextualLookup && content.task.entry.derivedInput?.wordLookup !== 'details'
            const effectiveLayout = (): QuickCardLayout => !expanded && canToggleLayout() ? 'compact' : 'standard'
            const onLayout = (): void => { void reposition(true) }
            // Re-rendering the same tree keeps component state; only the locale context changes.
            const render = (): void => {
                if (!root || closed) return
                const cardLayout = effectiveLayout()
                const task = content.task
                const entry = task.entry
                const capability = session.getWriteback()
                host.setAttribute('data-layout', cardLayout)
                sizing.update()
                // A render error in the content leaves the title bar working; one in the shell leaves a closable minimal card.
                root.render(createElement(LocaleProvider, { locale: currentLocale, children: createElement(ErrorBoundary, { onError: (error) => { shellFailed = true; reportFailure(error) }, fallback: () => createElement(QuickCardFallback, { onClose: close }), children: createElement(QuickCardShell, {
                    layout: cardLayout, collapsible: expanded && canToggleLayout(), pinned, onTogglePin: togglePin, onExpand: toggleLayout, onOpenSettings: openSettings, onClose: close, mover, sizing: sizing.attach, focusRequest, active: isActive(),
                    navigation: { canBack: session.canNavigate(-1), canForward: session.canNavigate(1), focusRequest: navigationFocus, navigate: session.navigate },
                    children: createElement(ErrorBoundary, { key: task.token, onError: reportFailure, fallback: () => createElement(QuickContentFallback), children: createElement(QuickTranslationRoot, {
                        selection: entry.selection,
                        translation: content.translation,
                        runtime,
                        speech,
                        workbench,
                        vocabulary,
                        layout: cardLayout,
                        task, display, activity,
                        ...(capability ? { writeback: capability } : {}),
                        truncated: entry.selectionTruncated,
                        onClose: close,
                        onLayout,
                    }) }),
                }) }) }))
            }

            const ui = await createShadowRootUi(ctx, {
                name: QUICK_UI_HOST_TAG,
                position: 'inline',
                anchor: 'body',
                css: quickUiCss,
                isolateEvents: true,
                onMount(container) {
                    stopModality = observeInputModality(container)
                    root = createRoot(container)
                    render()
                    resize = new ResizeObserver(onWindowResize)
                    resize.observe(container)
                    return root
                },
                onRemove(mounted) {
                    resize?.disconnect()
                    mounted?.unmount()
                },
            })
            const host = ui.shadowHost
            const sizing = connectCardSizing({ host, current: () => ({ layout: effectiveLayout(), locale: currentLocale, active: isActive(), task: content.task }), begin: () => { if (drag) return false; hold(); return true }, reposition: onLayout })

            const viewport = (): { width: number; height: number } => ({ width: Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth), height: window.innerHeight })
            const size = (): { width: number; height: number } => {
                const box = host.getBoundingClientRect()
                return { width: box.width, height: box.height }
            }
            const place = (next: CardPoint): void => {
                point = clampToViewport(next, size(), viewport(), window.devicePixelRatio || 1)
                applyHostPosition(host, point.x, point.y)
                host.toggleAttribute('data-menu-above', point.y > (window.innerHeight - 52) / 2)
            }
            // From now on the card stays where it is; positions still being computed are dropped.
            const hold = (): void => {
                clearMove()
                mode = 'held'
                positionToken += 1
            }
            const reposition = async (clampOnly = false): Promise<void> => {
                if (closed) {
                    return
                }
                const token = ++positionToken
                if ((!isActive() || clampOnly) && point.x !== -10_000) { place(point); return }
                if (mode === 'held') { place(point); return }
                if (mode === 'anchor' && position) { place(placeFromAnchor(position, size(), viewport())); return }
                const near = await positionNearRect(content.task.entry.selection.rect, host, { placement: 'bottom-start', gap: 8 })
                // A drag or a refresh that started meanwhile owns the position now.
                if (closed || token !== positionToken || mode !== 'selection') return
                place(near)
            }

            /** Remembers the card's nearest edges; the worker skips an unchanged value. */
            const savePosition = (): void => {
                if (placement !== 'remembered') return
                const { width, height } = size()
                void runtime.setCardPosition(anchorFromRect({ left: point.x, top: point.y, width, height }, viewport())).catch(() => undefined)
            }

            function clearMove(): void {
                clearTimeout(nudgeTimer); nudgeTimer = undefined
                const previous = drag; drag = undefined
                if (previous) { try { previous.handle.releasePointerCapture(previous.pointerId) } catch { /* Already released. */ } }
                host.removeAttribute('data-dragging')
            }

            const mover: CardMover = {
                start(event, handle) {
                    if (!isActive() || drag || host.hasAttribute('data-sizing') || !event.isPrimary || event.button !== 0 || isControlClick(event)) return
                    // No text selection or focus change while dragging.
                    event.preventDefault()
                    try { handle.setPointerCapture(event.pointerId) } catch { /* the pointer is already gone */ }
                    hold()
                    drag = { pointerId: event.pointerId, dx: event.clientX - point.x, dy: event.clientY - point.y, moved: false, handle }
                    host.setAttribute('data-dragging', '')
                },
                move(event) {
                    if (drag?.pointerId !== event.pointerId) return
                    drag.moved = true
                    place({ x: event.clientX - drag.dx, y: event.clientY - drag.dy })
                },
                end(event) {
                    if (drag?.pointerId !== event.pointerId) return
                    const moved = drag.moved
                    clearMove()
                    if (moved) savePosition()
                },
                nudge(event) {
                    // Match the card's 16px / Shift 64px keyboard gestures.
                    const step = event.shiftKey ? 64 : 16
                    const moves: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
                    const delta = moves[event.key]
                    if (!delta || !isActive() || drag || host.hasAttribute('data-sizing')) return
                    event.preventDefault()
                    hold()
                    place({ x: point.x + delta[0], y: point.y + delta[1] })
                    // Remember a keyboard move after 500ms without another key.
                    nudgeTimer = setTimeout(() => { nudgeTimer = undefined; savePosition() }, 500)
                },
            }

            const togglePin = (): void => {
                if (!isActive()) return
                pinned = !pinned
                render()
            }
            // Reuse the same activation, reader and stream in both directions.
            const toggleLayout = (): void => {
                if (!isActive() || !canToggleLayout()) return
                clearMove()
                expanded = !expanded
                render()
            }
            const openSettings = (): void => {
                if (!isActive()) return
                void runtime.openOptions().catch(() => undefined)
            }

            // A pinned card stays through clicks elsewhere and the page's own Escape. A card that
            // can write its result also stays while the user places the caret in an editable field.
            const dismissOutside = (event: Event): void => {
                if (holdsOpen() || event.composedPath().includes(host) || session.getWriteback() && pressesEditable(event)) return
                close()
            }
            const onPointerDown = (event: PointerEvent): void => {
                if (event.pointerType !== 'mouse') dismissOutside(event)
            }
            const onMouseDown = (event: MouseEvent): void => {
                // A second click can land outside the smaller task accepted by the first click.
                if (event.detail <= 1) dismissOutside(event)
            }
            const onKeyDown = (event: KeyboardEvent): void => {
                // Escape that ends an input method's composition. Windows names such a key `Process`, macOS `Escape`.
                if (event.isComposing) return
                if (!shellFailed && event.composedPath().includes(host)) {
                    if (event.key === 'Escape' && (sizing.dismiss() || session.dismissLayer())) { event.preventDefault(); event.stopPropagation(); return }
                    const direction = navigationShortcut(event)
                    // On macOS an unhandled Cmd+[ or Cmd+] moves the page itself, so a card with steps keeps the key at both ends.
                    if (direction !== undefined && (session.canNavigate(-1) || session.canNavigate(1))) {
                        event.preventDefault()
                        if (session.navigate(direction)) ui.shadow.querySelector<HTMLElement>('.ai-card__navigation')?.focus()
                        return
                    }
                }
                if (event.key !== 'Escape' || (holdsOpen() && !event.composedPath().includes(host))) return
                close()
            }
            const onWindowResize = (): void => { void reposition() }

            const setPageActive = (active: boolean): void => {
                if (closed || activity.getSnapshot().active === active) return
                activity.setActive(active)
                if (!active) {
                    session.suspendTransient()
                    positionToken += 1
                    clearMove()
                    speech.cancel()
                } else void reposition(true)
                render()
            }

            function close(): void {
                if (closed) {
                    return
                }
                if (nudgeTimer !== undefined) {
                    savePosition()
                }
                clearMove()
                closed = true
                sizing.attach(null)
                session.close()
                activity.close()
                stopDisplay()
                stopSideButtons()
                stopModality()
                stopInvalidated()
                document.removeEventListener('pointerdown', onPointerDown, true)
                document.removeEventListener('mousedown', onMouseDown, true)
                document.removeEventListener('keydown', onKeyDown, true)
                window.removeEventListener('resize', onWindowResize)
                speech.cancel()
                content.translation.dispose()
                ui.remove()
                onClose()
            }

            // Theme and language before the first paint, position before it is visible.
            applyTheme(host, theme)
            applyAppearance(host, currentAppearance)
            host.lang = locale
            try {
                stopDisplay = subscribeSettingsProjection(projection => { if (!closed) display.receive(projection) })
                ui.mount()
                // Off-screen until positioned, avoids a flash at 0,0.
                applyHostPosition(host, point.x, point.y)
                await reposition()
                if (!closed) {
                    document.addEventListener('pointerdown', onPointerDown, true)
                    document.addEventListener('mousedown', onMouseDown, true)
                    document.addEventListener('keydown', onKeyDown, true)
                    window.addEventListener('resize', onWindowResize)
                    stopSideButtons = installSideButtonNavigation({ surface: host, enabled: () => !shellFailed && isActive(),
                        navigate: session.navigate, focus: () => { ui.shadow.querySelector<HTMLElement>('.ai-card__navigation')?.focus() } })
                    stopInvalidated = ctx.onInvalidated(close)
                }
            } catch (reason) { close(); throw reason }

            return {
                close,
                setPageActive,
                setContextEnabled(next) {
                    if (closed) return
                    hold()
                    session.setContextEnabled(next)
                },
                setTheme: (next) => applyTheme(host, next),
                setLocale: (next) => {
                    if (closed || next === currentLocale) return
                    currentLocale = next
                    host.lang = next
                    render()
                },
                setAppearance: (next) => {
                    if (closed || next.fontSize === currentAppearance.fontSize && next.density === currentAppearance.density && next.accentColor === currentAppearance.accentColor && next.cardOpacity === currentAppearance.cardOpacity) return
                    currentAppearance = { ...next }
                    applyAppearance(host, currentAppearance)
                    sizing.update()
                    void reposition()
                },
                isPinned: () => !closed && holdsOpen(),
                isControlContent: session.isControlContent,
                update(next) {
                    if (closed || shellFailed) return false
                    const focused = ui.shadow.activeElement
                    if (focused && !focused.closest('.ai-card__header')) focusRequest += 1
                    expanded = false
                    hold()
                    return session.openSource(next)
                },
            }
        },
    }
}
