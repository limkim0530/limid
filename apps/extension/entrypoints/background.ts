import { DEFAULT_SETTINGS, HISTORY_MAX_ITEMS, historyItemV1Schema, isApiKeyMissing, MAX_VOCABULARY_ITEMS, reconcileSettingsReferences, SETTINGS_PORT_V1, settingsSchema, TRANSLATION_PORT_V1, vocabularyItemV1Schema, workbenchSessionKey, type Settings, type SettingsPortMessageV1 } from '@limid/contracts'
import { backupKeysSchema, encryptedKeysSchema } from '@limid/contracts/backup-keys'
import { interfaceFailureSchema } from '@limid/contracts/diagnostics'
import { storedSyncSchema } from '@limid/contracts/sync'
import { defineBackground } from 'wxt/utils/define-background'
import { PROVIDER_MODELS_PORT_V1 } from '@limid/contracts/provider-models'
import { RECOGNITION_PORT_V1, recognitionStartSchema } from '@limid/contracts/recognition'
import { toPublicError } from '@limid/core'
import { resolveCapabilities } from '@limid/model-capabilities'
import { createChatGateway } from '../src/background/create-chat-gateway'
import { resolveProvider } from '../src/background/resolve-provider'
import { createCommandHandler } from '../src/background/command-handler'
import { createContextMenuClickHandler, registerContextMenu, updateContextMenu, type MenuState } from '../src/background/context-menu-handler'
import { createKernelClient } from '../src/background/kernel-client'
import { createConsent } from '../src/background/consent'
import { consoleDiagnostics, createSessionDiagnostics, type DiagnosticLogger } from '../src/background/diagnostics'
import { bumpHistoryRevision, createHistoryHandler, historySurfaceForSender } from '../src/background/history-handler'
import { createQuickCardHandler } from '../src/background/quick-card-handler'
import { createRuntimeRequestHandler } from '../src/background/runtime-request-handler'
import { createSitePolicyHandler, pagePolicyChanged } from '../src/background/site-policy-handler'
import { createManagementHandler, isExtensionPage, isRegionCapturePage, isWebPageContentScript } from '../src/background/management-handler'
import { createRegionCaptureHandler } from '../src/background/region-capture-handler'
import { mountRegionOverlay, readRegionImageRect, REGION_OVERLAY_CLOSE, REGION_OVERLAY_PORT } from '../src/platform/chrome/region-overlay'
import { createChromeFrameContext } from '../src/platform/chrome/frames/chrome-frame-context'
import { createFrameNavigationHandler } from '../src/background/frame-navigation-handler'
import { createSettingsPortHandler } from '../src/background/settings-port-handler'
import { requireEnabledFrame } from '../src/background/frame-source'
import { createModelCatalogs } from '../src/background/model-catalogs'
import { createProviderModelsHandler } from '../src/background/provider-models-handler'
import { createWorkbenchHandler } from '../src/background/workbench-handler'
import { handleTranslationPort } from '../src/background/translation-port-handler'
import { createTranslationResultCache } from '../src/background/translation-result-cache'
import { prepareTranslationRuntime, translationRuntime } from '../src/background/load-translation-runtime'
import { createPackagedCatalog } from '../src/platform/chrome/packaged-catalog'
import { createChromeCatalogRepository } from '../src/platform/chrome/storage/chrome-catalog-repository'
import { createChromeQuickCardPositionRepository } from '../src/platform/chrome/storage/chrome-quick-card-position-repository'
import { createChromeSettingsRepository, ensureTrustedStorageAccess } from '../src/platform/chrome/storage/chrome-settings-repository'
import { createDatabaseConnection } from '../src/platform/chrome/storage/indexeddb-database'
import { createIndexedDbHistoryRepository } from '../src/platform/chrome/storage/indexeddb-history-repository'
import { createIndexedDbVocabularyRepository, vocabularyDedupeKey } from '../src/platform/chrome/storage/indexeddb-vocabulary-repository'
import { historyDedupeKey } from '../src/platform/chrome/storage/history-dedupe-key'
import { toStoredHistoryItem } from '../src/platform/chrome/storage/stored-history-item'
import { createSyncGate, prepareSyncRuntime } from '../src/background/sync/load-sync-runtime'
import { createBackupGate, prepareBackupRuntime } from '../src/background/load-backup-runtime'
import { createVocabularyHandler, notifyVocabularyChanged } from '../src/background/vocabulary-handler'
import { resolveLocale } from '../src/i18n/locale'
import { failureTrace } from '../src/platform/failure-trace'

/**
 * Service Worker entry. All Chrome listeners are registered synchronously at
 * the top level so the worker can be woken by any of them. No DOM, no React.
 */
export default defineBackground(() => {
    prepareTranslationRuntime()
    prepareSyncRuntime()
    prepareBackupRuntime()
    // What did not work, for the "About" settings page.
    const record = createSessionDiagnostics(chrome.storage.session)
    const log: DiagnosticLogger = import.meta.env.DEV ? (event) => { consoleDiagnostics(event); if (!event.dev) record(event) } : record
    const openPanel = (windowId: number): Promise<void> => chrome.sidePanel.open({ windowId })
    self.addEventListener('unhandledrejection', (event) => {
        if (import.meta.env.DEV) console.error('[unhandledrejection]', event.reason)
        log({ event: 'worker.failed', detail: failureTrace(event.reason) })
    })
    const settings = createChromeSettingsRepository(chrome.storage.local, {
        onInvalid: (version) => log({ event: 'settings.invalid', detail: version }),
    })
    // Remote capability catalog cache: Options downloads and maps, the worker validates and writes.
    const catalog = createChromeCatalogRepository(chrome.storage.local, {
        onInvalid: (issues) => log({ event: 'catalog.invalid', detail: issues.join() }),
    })
    // Its own file, read when a request or a save first needs it; it never leaves the package, so no consent applies.
    const catalogs = createModelCatalogs(() => catalog.load(), createPackagedCatalog(), (error) => log({ event: 'catalog.unreadable', detail: failureTrace(error) }))
    // Remembered selection card position: UI state under its own key, written only here.
    const cardPosition = createChromeQuickCardPositionRepository(chrome.storage.local, {
        onInvalid: (issues) => log({ event: 'quick-card.position-invalid', detail: issues.join() }),
    })
    // Everything that leaves the worker goes through `consent.fetch`.
    const consent = createConsent({ extensionId: chrome.runtime.id, area: chrome.storage.local, fetch: globalThis.fetch.bind(globalThis) })
    const providerModels = createProviderModelsHandler({ extensionId: chrome.runtime.id, fetch: consent.fetch, log })
    // The worker is the only reader and writer of the history and vocabulary database.
    const database = createDatabaseConnection({ onUpgradeFailed: (error) => log({ event: 'database.upgrade-failed', detail: failureTrace(error) }) })
    const history = createIndexedDbHistoryRepository({ connection: database })
    // Marked words in open pages follow the vocabulary while marking is on.
    const vocabulary = createIndexedDbVocabularyRepository({ connection: database, onWordsChanged: () => {
        syncSoon()
        void settings.load().then(({ vocabulary: { highlight } }) => { if (highlight) broadcastSitePolicyRefresh() }).catch(() => undefined)
    } })
    const translationCache = createTranslationResultCache(chrome.storage.session)
    const backupRequests = createBackupGate({ extensionId: chrome.runtime.id, area: chrome.storage.local, settings, database, log })
    const notifyHistoryChanged = (): Promise<void> => bumpHistoryRevision(chrome.storage.session)
    const frames = createChromeFrameContext({ getAllFrames: details => chrome.webNavigation.getAllFrames(details), getFrame: details => chrome.webNavigation.getFrame(details) }, chrome.runtime.id)
    const settingsNotifications = createSettingsPortHandler({ extensionId: chrome.runtime.id, frames, settings })
    const broadcast = (message: SettingsPortMessageV1): void => settingsNotifications.broadcast(message)
    // Content scripts cannot observe session storage, so Quick UI cards learn about vocabulary changes over the settings port.
    const broadcastVocabularyChanged = (): void => broadcast({ version: 1, type: 'vocabulary.changed' })
    const onVocabularyChanged = (): Promise<void> => notifyVocabularyChanged(chrome.storage.session, broadcastVocabularyChanged)
    const sync = createSyncGate(chrome.runtime.id, {
        area: chrome.storage.local, alarms: chrome.alarms, settings, defaultSettings: DEFAULT_SETTINGS, database, history, vocabulary,
        fetch: consent.fetch, accepted: consent.accepted,
        keepAlive: () => { void chrome.runtime.getPlatformInfo() },
        appVersion: chrome.runtime.getManifest().version,
        limits: { history: HISTORY_MAX_ITEMS, vocabulary: MAX_VOCABULARY_ITEMS },
        schemas: { stored: storedSyncSchema, settings: settingsSchema, history: historyItemV1Schema, vocabulary: vocabularyItemV1Schema, encryptedKeys: encryptedKeysSchema, keys: backupKeysSchema },
        completeSettings: reconcileSettingsReferences, isApiKeyMissing,
        historyKey: historyDedupeKey, vocabularyKey: vocabularyDedupeKey, toHistoryRow: toStoredHistoryItem,
        onHistoryChanged: notifyHistoryChanged, onVocabularyChanged, log,
    })

    // Automatic sync.
    const syncFailed = (): void => log({ event: 'sync.schedule-failed' })
    const syncSoon = (): void => { void sync.changed().catch(syncFailed) }
    const syncAfterStart = (): void => { void sync.started().catch(syncFailed) }
    chrome.alarms.onAlarm.addListener(({ name }) => { void sync.alarm(name).catch(syncFailed) })

    void ensureTrustedStorageAccess(chrome.storage.local).catch((error: unknown) => {
        log({ event: 'storage.access-level-failed', detail: error instanceof Error ? error.name : 'unknown' })
    })
    void ensureTrustedStorageAccess(chrome.storage.session).catch(() => {
        log({ event: 'session.access-level-failed' })
    })

    // Worker -> kernel requests need no `tabs` permission.
    const kernel = createKernelClient((tabId, message, options) => chrome.tabs.sendMessage(tabId, message, options))
    const onFrameNavigation = createFrameNavigationHandler(frames, kernel)
    chrome.webNavigation.onCommitted.addListener(event => { void onFrameNavigation(event).catch(() => undefined) })
    chrome.webNavigation.onHistoryStateUpdated.addListener(event => { void onFrameNavigation(event).catch(() => undefined) })
    // Site rule and theme changes reach open pages through their kernels; tabs without one (browser pages, PDFs, the store) fail to answer and are ignored.
    const broadcastSitePolicyRefresh = (): void => {
        void chrome.tabs.query({}).then((tabs) => {
            for (const tab of tabs) {
                if (tab.id !== undefined && tab.id >= 0) void kernel.refreshSitePolicy(tab.id).catch(() => undefined)
            }
        }).catch(() => log({ event: 'site-policy.broadcast-failed' }))
    }

    // Interface language: `auto` follows the browser UI language; the menu titles are the worker's only copy.
    const uiLanguage = (): string => chrome.i18n.getUILanguage()
    const menuState = ({ appearance, sites, contextMenu }: Settings): MenuState => ({ locale: resolveLocale(appearance.language, uiLanguage()), paused: sites.paused, visible: contextMenu !== false })
    const syncMenu = async (): Promise<void> => { updateContextMenu(chrome.contextMenus, menuState(await settings.load())) }

    settings.subscribe((next, previous) => {
        syncSoon()
        settingsNotifications.settingsChanged(next)
        if (pagePolicyChanged(previous, next)) broadcastSitePolicyRefresh()
        if (previous?.sites.paused !== next.sites.paused || previous.appearance.language !== next.appearance.language || previous.contextMenu !== next.contextMenu) {
            try { updateContextMenu(chrome.contextMenus, menuState(next)) } catch { log({ event: 'contextmenu.sync-failed' }) }
        }
    })
    // A new card position reaches every open page the same way as a settings change, without a settings revision.
    cardPosition.subscribe(broadcastSitePolicyRefresh)
    // Pages turn on and off with the user's agreement, and the sync picks up where it stopped.
    consent.subscribe((accepted) => {
        broadcastSitePolicyRefresh()
        if (accepted) syncAfterStart()
    })
    // An explicit request without the agreement leads to the page that asks for it.
    const whenAccepted = async (run: () => Promise<void> | undefined): Promise<void> => { await (await consent.accepted() ? run() : chrome.runtime.openOptionsPage()) }

    chrome.runtime.onConnect.addListener((port) => {
        if (port.name === PROVIDER_MODELS_PORT_V1) {
            providerModels(port)
            return
        }
        const sender = port.sender
        if (!sender || (!isExtensionPage(sender, chrome.runtime.id, 'options.html') && !isExtensionPage(sender, chrome.runtime.id, 'sidepanel.html')
            && !isRegionCapturePage(sender, chrome.runtime.id) && !isWebPageContentScript(sender, chrome.runtime.id))) {
            port.disconnect()
            return
        }
        // For the side panel; disconnecting here would close it there too.
        if (port.name === REGION_OVERLAY_PORT) return
        if (port.name === SETTINGS_PORT_V1) {
            if (isRegionCapturePage(sender, chrome.runtime.id)) {
                port.disconnect()
                return
            }
            settingsNotifications.connect(port)
            return
        }
        if (port.name === RECOGNITION_PORT_V1) {
            // A picture leaves the browser: only the two pages that show the receiver may ask.
            if (!isExtensionPage(sender, chrome.runtime.id, 'sidepanel.html') && !isRegionCapturePage(sender, chrome.runtime.id)) {
                port.disconnect()
                return
            }
            try {
                translationRuntime.recognize(port, {
                    parse: (raw) => recognitionStartSchema.safeParse(raw).data?.payload,
                    settings, catalogs, resolveProvider, resolveCapabilities, createChatGateway, toPublicError, log,
                    fetch: consent.fetch,
                    keepAlive: () => { void chrome.runtime.getPlatformInfo() },
                })
            } catch { port.disconnect() }
            return
        }
        if (port.name !== TRANSLATION_PORT_V1) {
            port.disconnect()
            return
        }
        handleTranslationPort(port, {
            ...(isWebPageContentScript(sender, chrome.runtime.id) ? { validateSource: (signal: AbortSignal) => requireEnabledFrame(frames, settings, sender, signal) } : {}),
            settings,
            runtime: translationRuntime,
            fetch: consent.fetch,
            keepAlive: () => { void chrome.runtime.getPlatformInfo() },
            log,
            history,
            historySurface: historySurfaceForSender(port.sender, chrome.runtime.id),
            allowConnectionTest: isExtensionPage(sender, chrome.runtime.id, 'options.html'),
            translationCache,
            onHistoryRecorded: notifyHistoryChanged,
            vocabulary,
            onVocabularyChanged,
            catalogs,
        })
    })

    // Area recognition: freeze the visible tab, then mount the overlay page in its top frame.
    const regionCapture = createRegionCaptureHandler({
        settings, uiLanguage,
        activeTab: (windowId) => chrome.tabs.query({ active: true, windowId }).then((tabs) => tabs.length === 1 ? tabs[0] : undefined),
        capture: (windowId) => chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 95 }),
        mount: async (tabId, session) => {
            await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, injectImmediately: true, func: mountRegionOverlay,
                args: [`${chrome.runtime.getURL('/region-capture.html')}#${session}`, REGION_OVERLAY_CLOSE] })
        },
        readImageRect: async (tabId, srcUrl) => {
            const [frame] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: readRegionImageRect, args: [srcUrl] })
            return frame?.result ?? undefined
        },
        openPanel,
        enqueueHandoff: (windowId, snapshot) => workbench.enqueueHandoff(windowId, snapshot),
        createId: () => crypto.randomUUID(),
        log,
    })
    const runtimeRequests = createRuntimeRequestHandler({
        extensionId: chrome.runtime.id, frames,
        settings,
        openOptionsPage: () => chrome.runtime.openOptionsPage(),
        log,
        regionCapture,
    })
    const management = createManagementHandler(settings, chrome.runtime.id, catalogs, {
        catalog,
        ...(import.meta.env.DEV ? {
            onReset: (event) => log({ dev: true, event }),
            onCatalog: (event, detail) => log({ dev: true, event, ...(detail === undefined ? {} : { detail }) }),
        } : {}),
    })
    const workbench = createWorkbenchHandler({
        extensionId: chrome.runtime.id, frames,
        settings,
        session: chrome.storage.session,
        openPanel,
        createId: () => crypto.randomUUID(),
    })
    const historyRequests = createHistoryHandler({ extensionId: chrome.runtime.id, repository: { ...history, remove: (id) => sync.deleting('history', id, () => history.remove(id)), clear: () => sync.deleting('history', undefined, () => history.clear()) }, settings, session: chrome.storage.session, log })
    const vocabularyRequests = createVocabularyHandler({ extensionId: chrome.runtime.id, frames, repository: { ...vocabulary, forget: (id) => sync.deleting('vocabulary', id, () => vocabulary.forget(id)), clear: () => sync.deleting('vocabulary', undefined, () => vocabulary.clear()) }, settings, session: chrome.storage.session, onChanged: broadcastVocabularyChanged })
    // Site policy answers content scripts only, from `sender.url`; extension pages fall through and get no reply.
    const sitePolicy = createSitePolicyHandler({ extensionId: chrome.runtime.id, frames, settings, position: cardPosition, accepted: consent.accepted, uiLanguage, log })
    const quickCard = createQuickCardHandler({ extensionId: chrome.runtime.id, frames, repository: cardPosition, log })

    // Reply barriers only in the isolated E2E build; capture has already completed before a reply is held.
    let pauseBackupReply: ((message: unknown, response: unknown) => Promise<void>) | undefined
    let backupReplies: { hold: (type: 'create' | 'page', offset?: number) => void; resume: () => void;
        waiting?: { type: string; offset?: number | undefined } | undefined; events: string[] } | undefined
    type VocabularyReplyKind = 'list' | 'stats' | 'forget' | 'clear' | 'collect' | 'import' | 'review'
    interface VocabularyReplyMatch { query?: string; id?: string }
    interface VocabularyReplyEvent { type: string; query?: string; id?: string; cursor?: { id: string; updatedAt: number } }
    let pauseVocabularyReply: ((message: unknown, response: unknown) => Promise<void>) | undefined
    let vocabularyReplies: { hold(type: VocabularyReplyKind, match?: VocabularyReplyMatch): void; release(type: VocabularyReplyKind): void; cleanup(): void;
        waiting: Partial<Record<VocabularyReplyKind, { message: unknown; response: unknown }>>; events: VocabularyReplyEvent[] } | undefined
    if (import.meta.env.MODE === 'e2e') {
        let armed: { type: string; offset?: number | undefined } | undefined
        let resume: (() => void) | undefined
        const control = {
            waiting: undefined as { type: string; offset?: number | undefined } | undefined,
            events: [] as string[],
            hold(type: 'create' | 'page', offset?: number): void { armed = { type: `backup.snapshot.${type}`, offset } },
            resume(): void { const next = resume; resume = undefined; control.waiting = undefined; next?.() },
        }
        backupReplies = control
        pauseBackupReply = (raw, response): Promise<void> => {
            const message = raw as { type?: string; payload?: { offset?: number } }
            const reply = response as { type?: string }
            if (!message.type?.startsWith('backup.snapshot.')) return Promise.resolve()
            control.events.push(message.type)
            if (message.type !== armed?.type || (armed?.offset !== undefined && message.payload?.offset !== armed.offset)
                || (reply.type !== 'backup.snapshot.created' && reply.type !== 'backup.snapshot.page')) return Promise.resolve()
            control.waiting = { type: message.type, offset: message.payload?.offset }
            armed = undefined
            return new Promise((resolve) => { resume = resolve })
        }
        // Each kind consumes one gate after its real handler/transaction has finished; other kinds and later reads proceed.
        const kinds: VocabularyReplyKind[] = ['list', 'stats', 'forget', 'clear', 'collect', 'import', 'review']
        const vocabularyArmed = new Map<VocabularyReplyKind, VocabularyReplyMatch>()
        const vocabularyResumes = new Map<VocabularyReplyKind, () => void>()
        const vocabularyControl = {
            waiting: {} as Partial<Record<VocabularyReplyKind, { message: unknown; response: unknown }>>,
            events: [] as VocabularyReplyEvent[],
            hold(type: VocabularyReplyKind, match: VocabularyReplyMatch = {}): void {
                if (!kinds.includes(type) || vocabularyArmed.has(type) || vocabularyResumes.has(type)) throw new Error('Vocabulary reply gate is already held or invalid')
                vocabularyArmed.set(type, match)
            },
            release(type: VocabularyReplyKind): void {
                vocabularyArmed.delete(type)
                const resolve = vocabularyResumes.get(type)
                vocabularyResumes.delete(type)
                Reflect.deleteProperty(vocabularyControl.waiting, type)
                resolve?.()
            },
            cleanup(): void { for (const type of kinds) vocabularyControl.release(type); vocabularyControl.events.length = 0 },
        }
        vocabularyReplies = vocabularyControl
        pauseVocabularyReply = (raw, response): Promise<void> => {
            const message = raw as { type?: string; id?: string; payload?: { query?: string; cursor?: { id: string; updatedAt: number } } }
            const type = message.type?.replace(/^vocabulary\./, '') as VocabularyReplyKind
            if (!message.type?.startsWith('vocabulary.') || !kinds.includes(type)) return Promise.resolve()
            vocabularyControl.events.push({ type, ...(message.id ? { id: message.id } : {}), ...(message.payload?.query ? { query: message.payload.query } : {}), ...(message.payload?.cursor ? { cursor: message.payload.cursor } : {}) })
            const match = vocabularyArmed.get(type)
            if (!match || (match.query !== undefined && match.query !== (message.payload?.query ?? '')) || (match.id !== undefined && match.id !== message.id)) return Promise.resolve()
            vocabularyArmed.delete(type)
            vocabularyControl.waiting[type] = { message: raw, response }
            return new Promise((resolve) => { vocabularyResumes.set(type, resolve) })
        }
    }

    chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
        // Only our own content scripts and extension pages may talk to us.
        if (sender.id !== chrome.runtime.id) {
            return false
        }
        const failure = interfaceFailureSchema.safeParse(message)
        if (failure.success) {
            const { page, trace } = failure.data.payload
            log({ event: 'interface.failed', detail: `${page},${trace}` })
            return false
        }
        const pending = backupRequests(message, sender) ?? management(message, sender) ?? workbench(message, sender) ?? historyRequests(message, sender) ?? vocabularyRequests(message, sender) ?? sitePolicy(message, sender) ?? quickCard(message, sender) ?? sync.handle(message, sender) ?? consent.handle(message, sender) ?? runtimeRequests.handle(message, sender)
        if (!pending) {
            return false
        }
        void pending.catch((error: unknown) => {
            log({ event: 'worker.failed', detail: failureTrace(error) })
            return { version: 1 as const, type: 'error' as const, payload: { error: {
                code: 'UNKNOWN' as const, message: 'The extension could not complete the request.', retryable: true, reason: 'request-failed',
            } } }
        }).then(async (response) => {
            if (import.meta.env.MODE === 'e2e') {
                await pauseBackupReply?.(message, response)
                await pauseVocabularyReply?.(message, response)
            }
            sendResponse(response)
            if (response.type === 'error') log({ event: `${(message as { type: string }).type}.failed`, error: response.payload.error })
        })
        return true
    })

    // Chrome owns action/shortcut toggling and the per-window visible state. Reapply on every
    // worker start; explicit Quick/context-menu opens still accept new tasks.
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
        .catch(() => log({ event: 'sidepanel.behavior-failed' }))

    chrome.windows.onRemoved.addListener((windowId) => {
        void chrome.storage.session.remove(workbenchSessionKey(windowId)).catch(() => log({ event: 'session.cleanup-failed' }))
    })

    // Context menu: the only place that reads the selection outside a content
    // script, plus the pause switch and the two area recognition entries.
    const onContextMenuClick = createContextMenuClickHandler({
        settings, frames,
        openPanel,
        enqueueHandoff: workbench.enqueueHandoff,
        log,
        kernel,
        syncMenu,
        captureRegion: (entry) => whenAccepted(() => regionCapture.begin(entry)),
    })
    chrome.contextMenus.onClicked.addListener((info, tab) => {
        void onContextMenuClick(info, tab)
    })

    const runCommand = createCommandHandler({ kernel, log, captureRegion: regionCapture.begin })
    const onCommand = (...command: Parameters<typeof runCommand>): Promise<void> => whenAccepted(() => runCommand(...command))
    chrome.commands.onCommand.addListener((command, tab) => {
        void onCommand(command, tab)
    })

    // Items are created at once in the browser language (settings are not read on the install path), then changed to
    // the stored language, pause state and visibility. `onInstalled` and `onStartup` both fire on a fresh profile; registrations
    // are serialised so one run's removeAll cannot delete the items the other just created.
    let menuRegistration: Promise<void> = Promise.resolve()
    const registerMenus = (): void => {
        const fallback: MenuState = { locale: resolveLocale('auto', uiLanguage()), paused: false, visible: true }
        menuRegistration = menuRegistration
            .then(() => registerContextMenu(chrome.contextMenus, fallback))
            .then(syncMenu)
            .catch(() => log({ event: 'contextmenu.register-failed' }))
    }
    // Re-registering on startup picks up a changed browser language for `auto`.
    chrome.runtime.onStartup.addListener(registerMenus)
    chrome.runtime.onStartup.addListener(syncAfterStart)
    chrome.runtime.onInstalled.addListener((details) => {
        if (import.meta.env.DEV) log({ dev: true, event: 'runtime.installed', detail: details.reason })
        registerMenus()
        syncAfterStart()
        if (details.reason === 'install') {
            void chrome.runtime.openOptionsPage().catch(() => log({ event: 'onboarding.open-failed' }))
        }
    })

    if (import.meta.env.MODE === 'e2e') {
        // Playwright cannot click native context menus; the e2e build exposes the handler directly.
        Object.assign(globalThis, { __limidE2E: { contextMenuClick: onContextMenuClick, command: onCommand, backupReplies, vocabularyReplies } })
    }
})
