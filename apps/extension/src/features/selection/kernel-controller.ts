import type { AppearancePreferences, Locale, Theme } from '@limid/contracts'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import { failOpenSitePolicy, type QuickCardPreferences, type SitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { QuickUiApi, QuickUiContent, QuickUiHandle } from '../quick-translation/quick-ui-api'
import { DEFAULT_APPEARANCE_PREFERENCES } from '../appearance/appearance-values'
import { isAutoOpenEligible, settleDelay } from './auto-open'
import { KERNEL_SELECTION_LIMIT, limitCodePoints } from './kernel-message-handler'
import { startSelectionDetector, type SelectionDetectorOptions } from './selection-detector'
import { capturedControlSelection, type SelectionSnapshot } from './selection-snapshot'
import { createSelectionWriteback, type SelectionWriteback } from './selection-writeback'
import { createPageContextSource } from './page-context-source'
import type { PageContextSource } from './page-context-api'

export interface KernelControllerDeps {
    /** The Quick UI mounts against it; once invalid, nothing opens any more. */
    ctx: ContentScriptContext
    /** Whether the extension is still there. Unlike `ctx.isInvalid`, asking changes nothing. */
    runtimeAlive(): boolean
    ownHostTagNames: readonly string[]
    /** The trigger button next to a selection; `show` positions it asynchronously. */
    trigger: { show(snapshot: SelectionSnapshot): void; hide(): void; setAppearance(theme: Theme, locale: Locale, appearance: AppearancePreferences): void }
    loadQuickUi(): Promise<QuickUiApi>
    getSitePolicy(path?: string): Promise<SitePolicy>
    /** The live selection, read the same way as for the context menu. */
    readSelection(inputControls: boolean, previous?: SelectionSnapshot): SelectionSnapshot | undefined
    pathname(): string
    onPolicyApplied?: (policy: SitePolicy) => void
    requiresFrameContext?: boolean
    canAutoOpen?: () => boolean
    pageActive?: boolean
    /** Defaults to `startSelectionDetector`; tests drive its callbacks directly. */
    startDetector?: (options: SelectionDetectorOptions) => () => void
}

export interface KernelController {
    /** Opens the explicit or current live selection, or refreshes a pinned card in place. */
    openQuickUi(snapshot?: SelectionSnapshot): Promise<void>
    /** Asks the worker for this page's policy and applies it. */
    refreshPolicy(): Promise<void>
    refreshContext(): void
    blur(): void
    setPageActive(active: boolean): void
    /** SPA navigation check; true when the path changed and the new policy is on its way. */
    checkPath(): boolean
    /** The page replaced its whole content in place: our elements and listeners went with the old one. */
    restart(): void
    isEnabled(): boolean
    /** Read live by `selection.get`. */
    inputControls(): boolean
    /** True Document retirement closes every card, including pinned cards. */
    closeCards(): void
    /** The extension context is gone. */
    dispose(): void
}

/**
 * The Content Kernel's state: the page policy, the selection the trigger
 * offers, translate on selection and the one card.
 *
 * - Every open attempt takes a new `openGeneration`; a slower earlier attempt
 *   closes its card as soon as it finishes, so at most one card remains.
 * - A card has its own identity: `onClose` of a replaced card does nothing.
 * - The live caret writer of the current card is `cardWriteback`, revoked on
 *   every in-place refresh, navigation and close. The path check cannot replace
 *   revocation: once the new path is checked, an old handle would pass again.
 * - SPA navigation suspends listening, closes an unpinned card and keeps a
 *   pinned one until the new path's policy decides. Exclusion, pause,
 *   invalidation and page hide close every card at once.
 */
export function createKernelController(deps: KernelControllerDeps): KernelController {
    const startDetector = deps.startDetector ?? startSelectionDetector
    let enabled = false
    let pageActive = deps.pageActive ?? true
    let activityEpoch = 0
    let preservePinnedResult = false
    let theme: Theme = 'system'
    let locale: Locale = 'en'
    let appearance: AppearancePreferences = DEFAULT_APPEARANCE_PREFERENCES
    // Selections inside <textarea> / text-like <input>; read live by the detector and `selection.get`.
    let inputControls = true
    // Translate on selection and the card preferences apply from the next selection / card on.
    let autoOpen = false
    let card: QuickCardPreferences = failOpenSitePolicy().card
    let policyPath = deps.pathname()
    let policyGeneration = 0
    let stopDetector: (() => void) | undefined
    let currentSelection: SelectionSnapshot | undefined
    // The detector can clear its trigger selection on scroll while a card (or its lazy open) remains active. Always the
    // original snapshot: its identity links a text-control selection to its field.
    let cardSelection: SelectionSnapshot | undefined
    let quickUi: QuickUiHandle | undefined
    let cardId = 0
    let cardSerial = 0
    let cardWriteback: SelectionWriteback | undefined
    let cardPageContext: PageContextSource | undefined
    let openGeneration = 0
    let pendingAutoOpen: { timer: ReturnType<typeof setTimeout>; snapshot: SelectionSnapshot } | undefined

    const revokeWriteback = (): void => {
        cardWriteback?.revoke()
        cardWriteback = undefined
        cardPageContext?.revoke()
        cardPageContext = undefined
    }

    /**
     * An open card asks this while React renders it. `ctx.isInvalid` closes every card before it answers, and React would
     * then return to remove elements that are already gone, so a lost context closes them right after instead.
     */
    const contextLive = (): boolean => {
        if (deps.runtimeAlive()) return true
        queueMicrotask(() => { deps.ctx.notifyInvalidated() })
        return false
    }

    const cancelAutoOpen = (): void => {
        if (pendingAutoOpen) clearTimeout(pendingAutoOpen.timer)
        pendingAutoOpen = undefined
    }

    const closeCards = (): void => {
        openGeneration += 1
        revokeWriteback()
        const open = quickUi
        quickUi = undefined
        cardId = 0
        cardSelection = undefined
        preservePinnedResult = false
        open?.close()
    }

    const stopListening = (): void => {
        stopDetector?.()
        stopDetector = undefined
        cancelAutoOpen()
        currentSelection = undefined
        deps.trigger.hide()
    }

    const scheduleAutoOpen = (snapshot: SelectionSnapshot, delay: number): void => {
        const timer = setTimeout(() => {
            pendingAutoOpen = undefined
            if (!enabled || !pageActive || !autoOpen || deps.ctx.isInvalid || deps.canAutoOpen?.() === false || checkPath()) return
            // Re-read at the deadline: anything but the same page selection means the user has moved on.
            const live = deps.readSelection(inputControls, snapshot)
            if (live?.text !== snapshot.text || capturedControlSelection(live)) return
            void openQuickUi(live)
        }, delay)
        pendingAutoOpen = { timer, snapshot }
    }

    const listen = (): void => {
        stopDetector = startDetector({
            ownHostTagNames: deps.ownHostTagNames,
            inputControls: () => inputControls,
            captureGestureOwner: intent => {
                const epoch = activityEpoch, startedActive = pageActive || intent === 'pointer'
                return () => startedActive && pageActive && epoch === activityEpoch && enabled && !deps.ctx.isInvalid
            },
            onSelection: (snapshot, gesture) => {
                if (!enabled || !pageActive || deps.ctx.isInvalid || checkPath()) return
                cancelAutoOpen()
                currentSelection = snapshot
                const inControl = capturedControlSelection(snapshot) !== undefined
                if (autoOpen && isAutoOpenEligible({ source: gesture.source, changed: gesture.changed, inControl, inEditable: gesture.editable, text: snapshot.text })) {
                    deps.trigger.hide()
                    scheduleAutoOpen(snapshot, settleDelay(gesture))
                    return
                }
                deps.trigger.show(snapshot)
            },
            onClear: () => {
                cancelAutoOpen()
                currentSelection = undefined
                deps.trigger.hide()
            },
            onPress: (primary) => {
                const interrupted = pendingAutoOpen?.snapshot
                cancelAutoOpen()
                // A context-menu or middle click brings no selection of its own, so the selection keeps its trigger.
                if (pageActive && !primary && interrupted) deps.trigger.show(interrupted)
            },
        })
    }

    // Site policy: the worker decides from this page's URL; the rule list never reaches this bundle. While excluded or
    // paused, nothing listens for selections and no card stays, pinned ones included; `selection.get` for the context
    // menu keeps answering.
    const applyPolicy = (next: boolean): void => {
        if (!next && !preservePinnedResult) closeCards()
        if (next && preservePinnedResult) { preservePinnedResult = false; quickUi?.setContextEnabled(true) }
        if (next === enabled) return
        enabled = next
        if (next) listen()
        else stopListening()
    }

    const refreshPolicy = async (): Promise<void> => {
        const generation = ++policyGeneration
        const path = deps.pathname()
        let next = { ...failOpenSitePolicy(), enabled: !deps.requiresFrameContext }
        try {
            next = await deps.getSitePolicy(path.length <= 4096 ? path : undefined)
        } catch {
            // A child cannot fail open without a proved document; a proved Settings failure is answered by the worker.
        }
        if (deps.ctx.isInvalid || generation !== policyGeneration || path !== deps.pathname()) return
        // Theme and language first, so the trigger and an open card switch together with the verdict.
        theme = next.theme
        locale = next.locale
        appearance = next.appearance
        // A disabled control must lose its card and writeback handle immediately, including an in-flight open.
        if (!next.inputControls && (quickUi?.isControlContent() || currentSelection && capturedControlSelection(currentSelection) || cardSelection && capturedControlSelection(cardSelection))) {
            closeCards()
            cancelAutoOpen()
            currentSelection = undefined
            deps.trigger.hide()
        }
        inputControls = next.inputControls
        autoOpen = next.autoOpen
        if (!autoOpen) cancelAutoOpen()
        card = next.card
        deps.trigger.setAppearance(theme, locale, appearance)
        quickUi?.setTheme(theme)
        quickUi?.setLocale(locale)
        quickUi?.setAppearance(appearance)
        applyPolicy(next.enabled)
        deps.onPolicyApplied?.(next)
    }

    // Isolated-world code cannot observe page-world pushState directly; the content script polls pathname.
    const checkPath = (): boolean => {
        const path = deps.pathname()
        if (policyPath === path) return false
        policyPath = path
        enabled = false
        stopListening()
        openGeneration += 1
        if (quickUi?.isPinned()) revokeWriteback()
        else closeCards()
        void refreshPolicy()
        return true
    }

    const openQuickUi = async (snapshot?: SelectionSnapshot): Promise<void> => {
        cancelAutoOpen()
        if (checkPath() || !enabled || !pageActive) return
        let selection = snapshot
        let sourceSelection = snapshot
        if (!selection) {
            const fresh = deps.readSelection(inputControls, currentSelection)
            sourceSelection = fresh
            const current = currentSelection
            const previousControl = current && capturedControlSelection(current)
            const freshControl = fresh && capturedControlSelection(fresh)
            const sameTarget = previousControl && freshControl
                ? previousControl.control === freshControl.control && previousControl.value === freshControl.value
                    && previousControl.start === freshControl.start && previousControl.end === freshControl.end
                : !previousControl && !freshControl && current && fresh
                    && (['left', 'top', 'right', 'bottom', 'width', 'height'] as const).every(field => current.rect[field] === fresh.rect[field])
            selection = fresh && current?.text === fresh.text && sameTarget ? current : fresh
        }
        if (!selection) { currentSelection = undefined; deps.trigger.hide(); return }
        currentSelection = selection
        deps.trigger.hide()
        // Over-long selections are cut like the context menu's.
        const limited = limitCodePoints(selection.text, KERNEL_SELECTION_LIMIT)
        revokeWriteback()
        // A result for a cut selection covers only part of the range, so replacing the range would delete the rest.
        // Otherwise the card may write at whatever editable caret the page has, wherever the selection came from.
        const writeback = limited.truncated ? undefined : createSelectionWriteback({
            ownHostTagNames: deps.ownHostTagNames,
            isAllowed: () => contextLive() && pageActive && enabled && policyPath === deps.pathname(),
        })
        cardWriteback = writeback
        cardSelection = selection
        const inControl = capturedControlSelection(selection) !== undefined
        const pageContext = limited.truncated ? undefined : createPageContextSource(sourceSelection ?? selection, {
            ownHostTagNames: deps.ownHostTagNames,
            isAllowed: () => contextLive() && pageActive && enabled && policyPath === deps.pathname()
                && (!inControl || inputControls),
        })
        cardPageContext = pageContext
        const content: QuickUiContent = {
            selection: limited.truncated ? { ...selection, text: limited.text } : selection,
            ...(writeback ? { writeback } : {}),
            ...(limited.truncated ? { truncated: true } : {}),
            ...(capturedControlSelection(selection) ? { control: true } : {}),
            ...(pageContext ? { pageContext } : {}),
        }
        // A pinned card takes the selection in place and keeps its position.
        if (quickUi?.isPinned()) {
            openGeneration += 1
            if (quickUi.update(content)) return
        }
        const generation = ++openGeneration
        const previous = quickUi
        quickUi = undefined
        cardId = 0
        previous?.close()
        try {
            const api = await deps.loadQuickUi()
            if (deps.ctx.isInvalid || !enabled || !pageActive || generation !== openGeneration) {
                writeback?.revoke()
                pageContext?.revoke()
                return
            }
            const id = ++cardSerial
            let closed = false
            const opened = await api.open({
                ...content,
                ctx: deps.ctx,
                theme,
                locale,
                appearance,
                layout: card.layout,
                pinned: card.startPinned,
                placement: card.placement,
                ...(card.position ? { position: card.position } : {}),
                onClose: () => {
                    closed = true
                    if (cardId !== id) return
                    cardId = 0
                    quickUi = undefined
                    cardSelection = undefined
                    revokeWriteback()
                },
            })
            if (deps.ctx.isInvalid || !enabled || !pageActive || generation !== openGeneration) {
                opened.close()
                writeback?.revoke()
                pageContext?.revoke()
                return
            }
            if (closed) {
                revokeWriteback()
                cardSelection = undefined
                return
            }
            // Policy may change while the lazy mount awaits its first position. Apply the latest visual values
            // after the same open/context checks, preserving the selection and task key.
            opened.setTheme(theme)
            opened.setAppearance(appearance)
            opened.setPageActive(pageActive)
            quickUi = opened
            cardId = id
        } catch (error) {
            writeback?.revoke()
            pageContext?.revoke()
            if (generation === openGeneration) {
                cardWriteback = undefined
                cardSelection = undefined
            }
            console.warn('[limid] failed to open quick UI', error instanceof Error ? error.message : error)
        }
    }

    const refreshContext = (): void => {
        policyGeneration += 1
        enabled = false
        stopListening()
        openGeneration += 1
        revokeWriteback()
        preservePinnedResult = quickUi?.isPinned() === true
        if (preservePinnedResult) quickUi?.setContextEnabled(false)
        else closeCards()
        void refreshPolicy()
    }

    const setPageActive = (active: boolean): void => {
        if (pageActive && !active) activityEpoch += 1
        pageActive = active
        quickUi?.setPageActive(active)
        if (active) return
        cancelAutoOpen()
        currentSelection = undefined
        deps.trigger.hide()
        if (!quickUi) { openGeneration += 1; revokeWriteback(); cardSelection = undefined }
    }

    return {
        openQuickUi,
        refreshContext,
        blur: () => setPageActive(false),
        setPageActive,
        refreshPolicy,
        checkPath,
        restart: () => {
            closeCards()
            // The path and with it the policy stay as they are. Before the first answer, the policy starts the detector.
            if (!enabled) return
            stopListening()
            listen()
        },
        isEnabled: () => enabled,
        inputControls: () => inputControls,
        closeCards: () => {
            policyGeneration += 1
            setPageActive(false)
            enabled = false
            stopListening()
            closeCards()
        },
        dispose: () => {
            policyGeneration += 1
            enabled = false
            stopListening()
            closeCards()
        },
    }
}
