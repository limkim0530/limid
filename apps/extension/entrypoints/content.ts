import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root'
import { defineContentScript } from 'wxt/utils/define-content-script'
import { applyTheme } from '../src/features/appearance/apply-theme'
import { applyAppearance } from '../src/features/appearance/apply-appearance'
import { QUICK_UI_HOST_TAG, readQuickUiApi, TRIGGER_HOST_TAG, type QuickUiApi } from '../src/features/quick-translation/quick-ui-api'
import { createKernelController } from '../src/features/selection/kernel-controller'
import { createKernelMessageHandler, isFocusedLeafDocument } from '../src/features/selection/kernel-message-handler'
import { repositionSelectionTrigger } from '../src/features/selection/selection-trigger-position'
import { captureSelection, type SelectionSnapshot } from '../src/features/selection/selection-snapshot'
import { createHighlightSwitch } from '../src/features/vocabulary-highlight/highlight-switch'
import { readVocabularyHighlightApi } from '../src/features/vocabulary-highlight/vocabulary-highlight-api'
import { createRuntimeRequestClient } from '../src/platform/chrome/runtime/runtime-request-client'
import { kernelMessages } from '../src/i18n/messages/kernel'
import { createTranslator } from '../src/i18n/translator'
import triggerCss from '../src/features/selection/trigger.css?inline'

const OWN_HOSTS = [TRIGGER_HOST_TAG, QUICK_UI_HOST_TAG]

/** Imports a separate web-accessible script on first use; it registers itself on `globalThis`. */
function onDemand<T>(file: string, read: () => T | undefined): () => Promise<T> {
    let pending: Promise<T> | undefined
    return () => {
        pending ??= (async () => {
            const existing = read()
            if (existing) return existing
            const url = chrome.runtime.getURL(file)
            await import(/* @vite-ignore */ url)
            const api = read()
            if (!api) throw new Error(`${file} did not register itself`)
            return api
        })()
        pending.catch(() => {
            pending = undefined
        })
        return pending
    }
}

/**
 * Content Kernel: selection detection + a tiny trigger button. The React Quick UI
 * lives in a separate web-accessible bundle loaded on first use. No provider
 * clients, no storage, no secrets here. Whether this page is enabled at all, which
 * theme and which interface language to use, whether selections inside text controls
 * count, whether a selection opens the card at once and how the card looks, is
 * decided by the worker; the kernel only ever receives that page's answer, never the
 * site rules or the settings. Marking saved words is a third bundle, loaded only
 * when that answer asks for it. The state machine lives in `kernel-controller.ts`;
 * this file wires it to the page.
 */
export default defineContentScript({
    matches: ['<all_urls>'],
    allFrames: true,
    matchAboutBlank: true,
    runAt: 'document_idle',
    cssInjectionMode: 'manual',
    async main(ctx) {
        if (!/^https?:$/.test(location.protocol) && !/^about:(?:blank|srcdoc)(?:#.*)?$/.test(location.href) || window.origin === 'null') return
        const requiresFrameContext = window.top !== window

        let triggerButton: HTMLButtonElement | undefined
        let triggerLabel = createTranslator('en', kernelMessages).t('trigger')
        const labelTrigger = (): void => {
            if (!triggerButton) return
            triggerButton.setAttribute('aria-label', triggerLabel)
            triggerButton.title = triggerLabel
        }

        const trigger = await createShadowRootUi(ctx, {
            name: TRIGGER_HOST_TAG,
            position: 'inline',
            anchor: 'body',
            css: triggerCss,
            isolateEvents: true,
            onMount(container) {
                const button = document.createElement('button')
                button.type = 'button'
                button.className = 'ai-trigger'
                triggerButton = button
                labelTrigger()
                button.innerHTML =
                    '<svg viewBox="6 6 116 116" aria-hidden="true">' +
                    '<defs>' +
                    '<linearGradient id="lv" x1="10" y1="10" x2="41" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#3b82f6"/></linearGradient>' +
                    '<linearGradient id="lh" x1="10" y1="102" x2="118" y2="102" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0284c7"/><stop offset="100%" stop-color="#38bdf8"/></linearGradient>' +
                    '<linearGradient id="ld" x1="65" y1="26" x2="102" y2="63" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient>' +
                    '</defs>' +
                    '<rect class="ai-trigger__v" x="10" y="10" width="31" height="108" rx="15.5"/>' +
                    '<rect class="ai-trigger__h" x="10" y="87" width="108" height="31" rx="15.5"/>' +
                    '<rect class="ai-trigger__j" x="10" y="87" width="31" height="31" rx="15.5"/>' +
                    '<rect class="ai-trigger__d" x="65.5" y="26.5" width="36" height="36" rx="9" transform="rotate(45 83.5 44.5)"/>' +
                    '</svg>'
                button.addEventListener('pointerdown', (event) => {
                    // Keep the page selection intact while clicking the trigger.
                    event.preventDefault()
                })
                button.addEventListener('click', () => {
                    void controller.openQuickUi()
                })
                container.append(button)
                return button
            },
        })

        let visibleTriggerSelection: SelectionSnapshot | undefined
        let triggerPositionTicket = 0
        const hideTrigger = (): void => {
            triggerPositionTicket += 1
            visibleTriggerSelection = undefined
            if (trigger.mounted) {
                trigger.remove()
            }
        }

        const repositionTrigger = (snapshot: SelectionSnapshot): Promise<void> => {
            const ticket = ++triggerPositionTicket
            return repositionSelectionTrigger(snapshot, trigger.shadowHost,
                () => !ctx.isInvalid && Boolean(trigger.mounted) && ticket === triggerPositionTicket && visibleTriggerSelection === snapshot,
                hideTrigger)
        }
        const showTrigger = (snapshot: SelectionSnapshot): void => {
            if (ctx.isInvalid) return
            visibleTriggerSelection = snapshot
            if (!trigger.mounted) trigger.mount()
            void repositionTrigger(snapshot)
        }

        const loadQuickUiApi = onDemand<QuickUiApi>('/quick-ui.js', readQuickUiApi)
        // Saved words in the page text: off by default, and nothing is loaded until it is on.
        const savedWords = createHighlightSwitch(onDemand('/vocabulary-highlight.js', readVocabularyHighlightApi))

        const runtime = createRuntimeRequestClient((message) => chrome.runtime.sendMessage(message))
        const readSelection = (inputControls: boolean, previous?: SelectionSnapshot): SelectionSnapshot | undefined =>
            captureSelection(document.getSelection(), { ownHostTagNames: OWN_HOSTS, inputControls, activeElement: document.activeElement, ...(previous ? { previous } : {}) })
        let policySerial = 0
        let pageEventsLive = true
        let pageInitialized = false
        const controller = createKernelController({
            ctx,
            runtimeAlive: () => !ctx.signal.aborted && chrome.runtime?.id !== undefined,
            ownHostTagNames: OWN_HOSTS,
            trigger: {
                show: showTrigger,
                hide: hideTrigger,
                setAppearance: (theme, locale, appearance) => {
                    triggerPositionTicket += 1
                    applyTheme(trigger.shadowHost, theme)
                    applyAppearance(trigger.shadowHost, appearance)
                    trigger.shadowHost.lang = locale
                    triggerLabel = createTranslator(locale, kernelMessages).t('trigger')
                    labelTrigger()
                    if (visibleTriggerSelection && trigger.mounted) void repositionTrigger(visibleTriggerSelection)

                },
            },
            loadQuickUi: loadQuickUiApi,
            getSitePolicy: (path) => runtime.getSitePolicy(path),
            readSelection,
            pathname: () => location.pathname,
            onPolicyApplied: (policy) => {
                if (!pageEventsLive || ctx.isInvalid) return
                // document.open can clear listeners while the first policy read is awaiting its reply.
                // Bind with the same function identities when the detector becomes ready as well.
                bindPageEvents()
                savedWords.apply(policy)
                if (!pageInitialized) {
                    pageInitialized = true
                    controller.setPageActive(document.visibilityState !== 'hidden' && document.hasFocus())
                }
                if (import.meta.env.MODE === 'e2e') {
                    Object.assign(globalThis, { __limidE2E_KernelReady: true, __limidE2E_KernelPolicy: { enabled: policy.enabled, serial: ++policySerial, path: location.pathname } })
                }
            },
            requiresFrameContext,
            canAutoOpen: () => isFocusedLeafDocument(document),
            pageActive: document.visibilityState !== 'hidden' && document.hasFocus(),
        })

        // Isolated-world code cannot observe page-world pushState directly. Poll only pathname; no history monkey-patch or extra permission.
        const checkPath = (): void => { controller.checkPath() }
        let pageRoot = document.documentElement
        const navigationTimer = window.setInterval(() => {
            // `document.open` removes every listener here, ours included, and reports nothing. Editors refresh a preview frame that way.
            if (pageRoot !== document.documentElement) {
                pageRoot = document.documentElement
                bindPageEvents()
                controller.restart()
                if (import.meta.env.MODE === 'e2e') Object.assign(globalThis, { __limidE2E_KernelRoot: pageRoot })
            }
            checkPath()
        }, 500)
        if (import.meta.env.MODE === 'e2e') Object.assign(globalThis, { __limidE2E_KernelRoot: pageRoot })
        // Only a back/forward cache restore needs this: the initial load's pageshow can still reach this listener, but `main` already asks once.
        const onPageShow = (event: PageTransitionEvent): void => { if (event.persisted && !controller.checkPath()) void controller.refreshPolicy() }

        // Worker -> kernel requests: precise selection for the context menu, the translate-selection command and site
        // policy refreshes. A focused text control's selection counts too; with no pointer position the snapshot
        // anchors to the control's box.
        const onKernelMessage = createKernelMessageHandler({
            extensionId: chrome.runtime.id,
            getSelection: () => readSelection(controller.inputControls()),
            openQuickUi: (snapshot) => controller.openQuickUi(snapshot),
            isEnabled: () => { controller.checkPath(); return controller.isEnabled() },
            isFocusedLeaf: () => isFocusedLeafDocument(document),
            refreshContext: () => controller.refreshContext(),
            refreshPolicy: () => {
                void controller.refreshPolicy()
            },
        })
        chrome.runtime.onMessage.addListener(onKernelMessage)

        const onPageHide = (): void => { controller.closeCards() }
        const onBlur = (): void => controller.blur()
        const onVisibility = (): void => controller.setPageActive(document.visibilityState !== 'hidden' && document.hasFocus())
        const onFocus = (event: FocusEvent): void => {
            controller.setPageActive(document.visibilityState !== 'hidden' && document.hasFocus())
            if (event.target === window && requiresFrameContext && isFocusedLeafDocument(document)) void controller.refreshPolicy()
        }
        const onGesture = (event: Event): void => {
            if (event.isTrusted) controller.setPageActive(document.visibilityState !== 'hidden' && document.hasFocus())
        }
        function bindPageEvents(): void {
            window.addEventListener('popstate', checkPath)
            window.addEventListener('pageshow', onPageShow)
            window.addEventListener('pagehide', onPageHide)
            window.addEventListener('blur', onBlur)
            window.addEventListener('focus', onFocus, true)
            document.addEventListener('visibilitychange', onVisibility)
            document.addEventListener('pointerdown', onGesture, true)
            document.addEventListener('pointerup', onGesture, true)
            document.addEventListener('keydown', onGesture, true)
            document.addEventListener('keyup', onGesture, true)
        }
        bindPageEvents()

        ctx.onInvalidated(() => {
            pageEventsLive = false
            chrome.runtime.onMessage.removeListener(onKernelMessage)
            window.clearInterval(navigationTimer)
            window.removeEventListener('popstate', checkPath)
            window.removeEventListener('pageshow', onPageShow)
            window.removeEventListener('pagehide', onPageHide)
            window.removeEventListener('blur', onBlur)
            window.removeEventListener('focus', onFocus, true)
            document.removeEventListener('visibilitychange', onVisibility)
            document.removeEventListener('pointerdown', onGesture, true)
            document.removeEventListener('pointerup', onGesture, true)
            document.removeEventListener('keydown', onGesture, true)
            document.removeEventListener('keyup', onGesture, true)
            controller.dispose()
            savedWords.stop()
            if (import.meta.env.MODE === 'e2e') {
                Reflect.deleteProperty(globalThis, '__limidE2E_KernelReady')
                Reflect.deleteProperty(globalThis, '__limidE2E_KernelPolicy')
                Reflect.deleteProperty(globalThis, '__limidE2E_KernelRoot')
            }
        })

        await controller.refreshPolicy()
    },
})
