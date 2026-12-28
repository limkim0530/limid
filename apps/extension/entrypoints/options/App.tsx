import { PageSelect } from '../../src/ui/page-controls/PageSelect'
import {
    defaultActions, isApiKeyMissing, MAX_ACTIONS, reconcileSettingsReferences, settingsSchema,
    type ActionSettings, type ProviderSettings, type RemoteCatalogSnapshot, type Settings,
} from '@limid/contracts'
import { getDialectPreset } from '@limid/provider-clients/shared'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ActionSettingsPage } from '../../src/features/actions/ActionSettingsPage'
import { CatalogSection } from '../../src/features/catalog/CatalogSection'
import { useCatalog, type UseCatalogOptions } from '../../src/features/catalog/use-catalog'
import { applyTheme } from '../../src/features/appearance/apply-theme'
import type { SavedAppearance } from '../../src/features/appearance/saved-appearance'
import { applyAppearance } from '../../src/features/appearance/apply-appearance'
import { applyBackgroundTint } from '../../src/features/appearance/background-tint'
import { DEFAULT_UI_APPEARANCE } from '../../src/features/appearance/appearance-values'
import type { BackupSectionOptions } from '../../src/features/data/backup/BackupSection'
import { ResetSettingsControl } from '../../src/features/data/ResetSettingsSection'
import { ProviderEditor } from '../../src/features/providers/ProviderEditor'
import { ProviderConnectionTest } from '../../src/features/providers/ProviderConnectionTest'
import { appendDiscoveredModels, type AppendDiscoveredModelsResult } from '../../src/features/providers/append-discovered-models'
import { useProviderConnectionTest } from '../../src/features/providers/use-provider-connection-test'
import { useProviderModels, type ProviderModelsScope } from '../../src/features/providers/use-provider-models'
import { FieldIssuesProvider, findSettingsField } from '../../src/features/settings/field-issue'
import { GeneralSettingsPage } from '../../src/features/settings/GeneralSettingsPage'
import { isGeneralGroup, settingsDestinationLabel, type SettingsDestination } from '../../src/features/settings/general-groups'
import { useGeneralNavigation } from '../../src/features/settings/general-navigation'
import type { GeneralSectionScope } from '../../src/features/settings/general-section-context'
import { currentSettingsNavigation, OptionsNavigation } from '../../src/features/settings/OptionsNavigation'
import { sameSettings } from '../../src/features/settings/same-settings'
import { collectSettingsIssues, remainingSettingsIssues, settingsIssueText, type SettingsIssue } from '../../src/features/settings/settings-issues'
import { useSettingsReadOwner, type SettingsMutationKind, type SettingsMutationLease } from '../../src/features/settings/settings-read-owner'
import { canFocusSettingsTarget, useSettingsFocus } from '../../src/features/settings/use-settings-focus'
import { failureText, isPublicErrorCarrier } from '../../src/i18n/describe-error'
import { displayActionName } from '../../src/i18n/action-names'
import { readUiLanguage, resolveLocale } from '../../src/i18n/locale'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { LocaleProvider, useDocumentLocale, useMessages } from '../../src/i18n/react'
import { configureZodLocale } from '../../src/i18n/zod-locale'
import type { BackupClient } from '../../src/platform/chrome/runtime/backup-client'
import type { CatalogClient } from '../../src/platform/chrome/runtime/catalog-client'
import type { ConsentClient } from '../../src/platform/chrome/runtime/consent-client'
import type { AboutSectionProps } from '../../src/features/about/AboutSection'
import type { HistoryClient } from '../../src/platform/chrome/runtime/history-client'
import type { LastBackupClient } from '../../src/platform/chrome/runtime/backup-reminder-client'
import type { OptionsPageDestination, ProviderOptionsResult, ProviderOptionsSubscription } from '../../src/platform/chrome/runtime/options-provider-navigation'
import type { ProviderModelsClient } from '../../src/platform/chrome/runtime/provider-models-client'
import type { SettingsClient } from '../../src/platform/chrome/runtime/settings-client'
import type { SyncClient } from '../../src/platform/chrome/runtime/sync-client'
import type { ConnectionTestClient } from '../../src/platform/chrome/runtime/translation-port-client'
import type { VocabularyClient } from '../../src/platform/chrome/runtime/vocabulary-client'
import type { SpeechSynthesizer } from '../../src/platform/web-speech/web-speech-synthesizer'
import { PlusIcon, RefreshIcon, TrashIcon } from '../../src/ui/icons'
import { observeInputModality } from '../../src/ui/input-modality'

type OptionsKey = keyof typeof optionsMessages.en

/** Errors keep their raw cause and are worded at render time, so a language change re-translates them. */
type PageError = { key: OptionsKey; reason?: unknown } | { issues: readonly SettingsIssue[] }

/** What the last Save found and `draft` has not fixed yet; other errors belong to the attempt that raised them. */
const remainingError = (previous: PageError | undefined, draft: Settings): PageError | undefined => {
    if (!previous || !('issues' in previous)) return undefined
    const issues = remainingSettingsIssues(previous.issues, settingsIssues(draft))
    return issues.length ? { issues } : undefined
}

/** The problem card names this many; the header always gives the full count. */
const SHOWN_ISSUES = 3

const settingsIssues = (draft: Settings): SettingsIssue[] => {
    const parsed = settingsSchema.safeParse(draft)
    return parsed.success ? [] : collectSettingsIssues(parsed.error.issues, draft)
}

/** Until one is chosen here, or once that one is gone, the page shows the default provider. */
const selectedProvider = (draft: Settings | undefined, id: string) => draft?.providers.find(item => item.id === id)
    ?? draft?.providers.find(item => item.id === draft.defaultProviderId) ?? draft?.providers[0]
const selectedAction = (draft: Settings | undefined, id: string) => draft?.actions.find(item => item.id === id) ?? draft?.actions[0]
/** Same fallback as the model editor, so both start on the same model. */
const modelForTest = (provider: ProviderSettings, index: number): number => provider.models[index] ? index : 0

export interface AppProps {
    settings: SettingsClient
    providersNavigation?: ProviderOptionsSubscription
    /** Remote capability catalog cache. */
    catalog: CatalogClient
    /** The model catalog shipped in the package, or undefined when it could not be read. */
    packagedCatalog: RemoteCatalogSnapshot | undefined
    /** Test seam for the catalog download (URL, fetch, clock). */
    catalogOptions?: UseCatalogOptions | undefined
    modelsClient: ProviderModelsClient
    connectionTest: ConnectionTestClient
    history: HistoryClient
    vocabulary: VocabularyClient
    /** Backup import batches; Options only. */
    backup: BackupClient
    /** The time of the last backup. */
    lastBackup?: LastBackupClient
    /** Sync over WebDAV. */
    sync?: SyncClient
    /** Withdraws the agreement to send data. */
    consent?: ConsentClient
    about?: AboutSectionProps
    /** Test seam for the backup export (clock, version, download). */
    backupOptions?: BackupSectionOptions | undefined
    speech: SpeechSynthesizer
    /** Opens the browser's shortcut settings. */
    openShortcuts?: () => void
    createId: () => string
    /** Browser UI language; defaults to `chrome.i18n.getUILanguage()`. */
    uiLanguage?: string
    /** The look shown until the settings arrive; defaults to the browser's language and theme. */
    savedAppearance?: SavedAppearance
}

export function App({ settings, providersNavigation, catalog: catalogClient, packagedCatalog, catalogOptions, modelsClient, connectionTest, history, vocabulary, backup, lastBackup, sync, consent, about, backupOptions, speech, openShortcuts, createId, uiLanguage, savedAppearance }: AppProps) {
    const [draft, setDraft] = useState<Settings>()
    const [destination, setDestination] = useState<SettingsDestination>('providers')
    const [providerId, setProviderId] = useState('')
    const [actionId, setActionId] = useState('translate')
    const [dirty, setDirty] = useState(false)
    const dirtyRef = useRef(false)
    /** What the draft is compared with: the settings last loaded, saved or imported on this page. */
    const adopted = useRef<Settings | undefined>(undefined)
    const readReady = useRef(false)
    const readFailed = useRef(false)
    const canStart = useCallback(() => readReady.current, [])
    const shell = useRef<HTMLDivElement>(null)
    useEffect(() => shell.current ? observeInputModality(shell.current) : undefined, [])
    const { owner, mutation } = useSettingsReadOwner(settings)
    const general = useGeneralNavigation({ owner, history, vocabulary, backup, speech, canStart }, isGeneralGroup(destination) ? destination : undefined)
    const saving = mutation === 'save'
    const settingsBusy = mutation !== undefined
    const pendingRefresh = useRef(false)
    const externalRead = useRef(false)
    const refreshRef = useRef<(() => void) | undefined>(undefined)
    const navigationElement = useRef<HTMLDivElement>(null)
    const settingsScroll = useRef<HTMLDivElement>(null)
    const settingsContent = useRef<HTMLElement>(null)
    const problemCard = useRef<HTMLDivElement>(null)
    const reviewRequest = useRef<{ destination: SettingsDestination; heading?: 'vocabulary' | 'data'; field?: string; fieldOnly?: boolean; trigger: HTMLElement; current: () => boolean } | undefined>(undefined)
    /** The model a problem belongs to; a new object each time, so asking twice shows it twice. */
    const [shownModel, setShownModel] = useState<{ index: number | undefined }>()
    const showDestination = useRef<(destination: OptionsPageDestination) => ProviderOptionsResult>(() => 'busy')
    const focus = useSettingsFocus(settings)
    const resetFocus = useRef<ReturnType<typeof focus.capture> | undefined>(undefined)
    const [externalChange, setExternalChange] = useState(false)
    const externalChangeRef = useRef(false)
    const markExternalChange = useCallback((changed: boolean): void => { externalChangeRef.current = changed; setExternalChange(changed) }, [])
    const [error, setError] = useState<PageError>()
    const [readError, setReadError] = useState<PageError>()
    readReady.current = draft !== undefined && readError === undefined
    readFailed.current = readError !== undefined
    const navigationReady = draft !== undefined && readError === undefined
    useEffect(() => navigationReady ? providersNavigation?.(next => showDestination.current(next)) : undefined, [providersNavigation, navigationReady])
    const [testModel, setTestModel] = useState(0)
    const [credentialEpoch, setCredentialEpoch] = useState(0)
    const [capabilitiesExpanded, setCapabilitiesExpanded] = useState(false)
    const testButton = useRef<HTMLButtonElement>(null)
    const scopeRef = useRef({ draft, destination, providerId, actionId, testModel })
    scopeRef.current = { draft, destination, providerId, actionId, testModel }
    const catalogVisit = useRef(0)
    const catalog = useCatalog(catalogClient, catalogOptions ?? {}, { owner, canStart, getVisit: () => scopeRef.current.destination === 'providers' ? catalogVisit.current : undefined })
    const catalogs = useMemo(() => ({ packaged: packagedCatalog, refreshed: catalog.snapshot }), [packagedCatalog, catalog.snapshot])
    const provider = selectedProvider(draft, providerId)
    const action = selectedAction(draft, actionId)
    const failRead = useCallback((failure: PageError): void => {
        readReady.current = false
        readFailed.current = true
        catalog.invalidate()
        general.navigation.interruptTransient()
        setReadError(failure)
    }, [catalog.invalidate, general.navigation])
    const probe = useProviderConnectionTest({ client: connectionTest, canStart, getTarget: () => {
        const latest = scopeRef.current
        if (latest.destination !== 'providers' || !latest.draft || !owner.current() || owner.busy()) return undefined
        const selected = selectedProvider(latest.draft, latest.providerId)
        const model = selected?.models[modelForTest(selected, latest.testModel)]
        // The name never reaches the provider, so a blank one must not block the test.
        return selected && model && { ...selected, name: selected.name.trim() || selected.id, models: [model], defaultModelId: model.id }
    } })
    const getDiscoveryScope = useCallback((): ProviderModelsScope | undefined => {
        const latest = scopeRef.current
        if (latest.destination !== 'providers') return undefined
        const selected = selectedProvider(latest.draft, latest.providerId)
        if (!selected) return undefined
        return { providerId: selected.id, connection: { protocol: selected.protocol, dialect: selected.dialect, baseUrl: selected.baseUrl, apiKey: selected.apiKey } }
    }, [])
    const discovery = useProviderModels({ client: modelsClient, owner, getScope: getDiscoveryScope, canStart })

    // The draft's language previews on this page at once, like the theme; other surfaces follow after Save.
    const browserLanguage = useMemo(() => uiLanguage ?? readUiLanguage(), [uiLanguage])
    const [initialAppearance] = useState(() => savedAppearance?.read() ?? DEFAULT_UI_APPEARANCE)
    const appearance = draft?.appearance ?? initialAppearance
    const locale = resolveLocale(appearance.language, browserLanguage)
    const t = useMessages(optionsMessages, locale)
    const common = useMessages(commonMessages, locale)
    useDocumentLocale(locale, t.t('doc.title'))
    // zod's own issue messages (pre-save validation, catalog mapping) follow the interface language too.
    useEffect(() => { configureZodLocale(locale) }, [locale])

    const synchronizeDraft = useCallback((next: Settings): void => {
        const latest = scopeRef.current
        const previous = selectedProvider(latest.draft, latest.providerId)
        const selected = selectedProvider(next, latest.providerId)
        const nextProviderId = selected?.id ?? ''
        const nextActionId = selectedAction(next, latest.actionId)?.id ?? ''
        const nextTestModel = previous?.id === selected?.id ? latest.testModel : 0
        scopeRef.current = { ...latest, draft: next, providerId: nextProviderId, actionId: nextActionId, testModel: nextTestModel }
        setProviderId(nextProviderId)
        setActionId(nextActionId)
        setTestModel(nextTestModel)
        // Shown once: what is chosen or removed from here on must not bring it back.
        setShownModel(undefined)
    }, [])

    const adopt = useCallback((next: Settings): void => {
        catalog.invalidate()
        general.navigation.settingsAdopted()
        discovery.invalidate()
        probe.invalidate()
        setCredentialEpoch(value => value + 1)
        synchronizeDraft(next)
        owner.invalidateReads()
        externalRead.current = false
        adopted.current = next
        savedAppearance?.write(next.appearance)
        dirtyRef.current = false
        setDirty(false)
        markExternalChange(false)
        // The draft with the problems is gone; a failed operation stays reported.
        setError(previous => previous && 'issues' in previous ? remainingError(previous, next) : previous)
        setReadError(undefined)
        readReady.current = true
        readFailed.current = false
        setDraft(next)
    }, [owner, catalog.invalidate, discovery.invalidate, general.navigation, probe.invalidate, synchronizeDraft, markExternalChange, savedAppearance])
    useLayoutEffect(() => {
        scopeRef.current = { ...scopeRef.current, draft: undefined, providerId: '', actionId: 'translate', testModel: 0 }
        adopted.current = undefined
        dirtyRef.current = false
        readReady.current = false
        readFailed.current = false
        pendingRefresh.current = false
        externalRead.current = false
        refreshRef.current = undefined
        resetFocus.current = undefined
        reviewRequest.current = undefined
        setDraft(undefined)
        setDirty(false)
        markExternalChange(false)
        setError(undefined)
        setReadError(undefined)
        setProviderId('')
        setActionId('translate')
        setTestModel(0)
        setCapabilitiesExpanded(false)
        probe.invalidate()
    }, [owner, probe.invalidate, markExternalChange])
    const refresh = useCallback((external = false): void => {
        if (!owner.current() || readFailed.current) return
        if (owner.busy()) { pendingRefresh.current = true; return }
        if (dirtyRef.current) { if (external) markExternalChange(true); return }
        const ticket = owner.beginRead()
        externalRead.current = external
        void settings.load().then((next) => {
            if (!ticket.current()) return
            if (dirtyRef.current || owner.busy()) return
            adopt(next)
        }).catch((reason: unknown) => {
            if (ticket.current()) failRead({ key: 'load.failed', reason })
        }).finally(() => { if (ticket.current()) externalRead.current = false })
    }, [settings, owner, adopt, failRead, markExternalChange])
    useEffect(() => {
        refreshRef.current = () => refresh()
        const stop = settings.subscribe(() => refresh(true))
        refresh()
        return () => { stop(); refreshRef.current = undefined }
    }, [settings, refresh])
    const beginMutation = useCallback((kind: SettingsMutationKind): SettingsMutationLease | undefined => {
        const lease = owner.beginMutation(kind)
        if (!lease) return undefined
        catalog.invalidate()
        discovery.invalidate()
        probe.invalidate()
        externalRead.current = false
        return {
            current: () => lease.current(),
            release: () => {
                const current = lease.current()
                lease.release()
                if (!current || !pendingRefresh.current) return
                pendingRefresh.current = false
                if (dirtyRef.current) markExternalChange(true)
                else refreshRef.current?.()
            },
        }
    }, [owner, catalog.invalidate, discovery.invalidate, probe.invalidate, markExternalChange])
    const currentNavigation = () => currentSettingsNavigation(navigationElement.current)
    useLayoutEffect(() => { if (settingsScroll.current) settingsScroll.current.scrollTop = 0 }, [destination])
    // Focus must not land under the card, whose height follows its text; measured before the review below moves focus.
    useLayoutEffect(() => {
        const pane = settingsScroll.current, card = problemCard.current
        if (!pane || !card) return
        const measure = (): void => { pane.style.setProperty('--settings-problem-height', `${card.offsetHeight}px`) }
        measure()
        window.addEventListener('resize', measure)
        return () => {
            window.removeEventListener('resize', measure)
            pane.style.removeProperty('--settings-problem-height')
        }
    })
    useLayoutEffect(() => {
        const review = reviewRequest.current
        if (!review) return
        reviewRequest.current = undefined
        if (!review.current() || scopeRef.current.destination !== review.destination || (document.activeElement !== review.trigger && document.activeElement !== document.body)) return
        const field = review.field === undefined ? undefined : findSettingsField(settingsContent.current, review.field)
        if (canFocusSettingsTarget(field)) {
            if (field.parentElement instanceof HTMLDetailsElement) field.parentElement.open = true
            field.focus()
            return
        }
        if (review.fieldOnly) return
        const target = settingsContent.current?.querySelector<HTMLElement>(`[data-settings-heading="${review.heading ?? review.destination}"]`)
        if (canFocusSettingsTarget(target)) {
            if (review.heading) target.scrollIntoView({ block: 'start' })
            target.focus({ preventScroll: review.heading !== undefined })
        }
    })

    // The draft previews on this page at once; other surfaces follow after Save.
    const { theme, fontSize, density, accentColor, backgroundTint } = appearance
    useEffect(() => {
        applyTheme(document.documentElement, theme)
    }, [theme])
    useEffect(() => {
        applyAppearance(document.documentElement, { fontSize, density, accentColor })
    }, [fontSize, density, accentColor])
    useEffect(() => {
        applyBackgroundTint(document.documentElement, accentColor, backgroundTint)
    }, [accentColor, backgroundTint])

    const edit = (next: Settings): void => {
        if (!readReady.current || !owner.current() || owner.busy()) return
        const reconciled = reconcileSettingsReferences(next)
        // Undoing an edit by hand leaves nothing to save.
        const unsaved = !sameSettings(reconciled, adopted.current)
        if (unsaved) {
            if (externalRead.current) markExternalChange(true)
            owner.invalidateReads()
            externalRead.current = false
        }
        dirtyRef.current = unsaved
        setDirty(unsaved)
        setError(previous => remainingError(previous, reconciled))
        probe.invalidate()
        synchronizeDraft(reconciled)
        discovery.syncScope()
        setDraft(reconciled)
        // Another page's change only waited for this draft, which no longer holds anything of its own.
        if (!unsaved && externalChangeRef.current) refresh(true)
    }
    const missingActions = defaultActions().filter(item => !draft?.actions.some(existing => existing.id === item.id))
    const restoreSlotsNeeded = Math.max(0, (draft?.actions.length ?? 0) + missingActions.length - MAX_ACTIONS)
    const restoreActions = (): void => {
        const latest = scopeRef.current.draft
        if (!latest || !readReady.current || !owner.current() || owner.busy() || scopeRef.current.destination !== 'actions') return
        const missing = defaultActions().filter(item => !latest.actions.some(existing => existing.id === item.id))
        if (!missing.length || latest.actions.length + missing.length > MAX_ACTIONS) return
        edit({ ...latest, actions: [...latest.actions, ...missing] })
    }
    const updateProvider = (next: ProviderSettings): void => {
        const latest = scopeRef.current
        if (latest.draft && latest.destination === 'providers' && selectedProvider(latest.draft, latest.providerId)?.id === next.id) {
            edit({ ...latest.draft, providers: latest.draft.providers.map(item => item.id === next.id ? next : item) })
        }
    }
    const updateAction = (next: ActionSettings): void => {
        const latest = scopeRef.current
        if (latest.draft && latest.destination === 'actions' && selectedAction(latest.draft, latest.actionId)?.id === next.id) {
            edit({ ...latest.draft, actions: latest.draft.actions.map(item => item.id === next.id ? next : item) })
        }
    }
    const chooseProvider = (id: string): void => {
        const latest = scopeRef.current
        if (!readReady.current || !owner.current() || owner.busy() || latest.destination !== 'providers' || !latest.draft?.providers.some(item => item.id === id)) return
        if (selectedProvider(latest.draft, latest.providerId)?.id !== id) {
            setCapabilitiesExpanded(false)
            probe.invalidate()
            setTestModel(0)
            setCredentialEpoch(value => value + 1)
            scopeRef.current = { ...latest, providerId: id, testModel: 0 }
        } else scopeRef.current = { ...latest, providerId: id }
        discovery.syncScope()
        setShownModel(undefined)
        setProviderId(id)
    }
    const chooseAction = (id: string): void => {
        const latest = scopeRef.current
        if (!readReady.current || !owner.current() || owner.busy() || latest.destination !== 'actions' || !latest.draft?.actions.some(item => item.id === id)) return
        scopeRef.current = { ...latest, actionId: id }
        setActionId(id)
    }
    const chooseDestination = (next: SettingsDestination): boolean => {
        const current = scopeRef.current.destination
        if (!readReady.current || !owner.current() || owner.busy()) return false
        if (next === current) return true
        if (isGeneralGroup(next)) { if (!general.navigation.enter(next)) return false }
        else general.navigation.leave()
        scopeRef.current = { ...scopeRef.current, destination: next }
        if (current === 'providers' || next === 'providers') {
            catalogVisit.current += 1
            catalog.invalidate()
            if (next === 'providers') catalog.reload()
        }
        if (current === 'providers') {
            setCapabilitiesExpanded(false)
            probe.invalidate()
            // The editor starts on its first model again when the page comes back.
            scopeRef.current = { ...scopeRef.current, testModel: 0 }
            setTestModel(0)
            setShownModel(undefined)
            setCredentialEpoch(value => value + 1)
        }
        discovery.syncScope()
        setDestination(next)
        return true
    }
    showDestination.current = next => {
        if (next !== 'providers') {
            const group = next === 'vocabulary' ? 'learning' : next
            const trigger = document.activeElement
            if (!chooseDestination(group)) return 'busy'
            const lifetime = owner.captureLifecycle(), scope = general.navigation.scope(group)
            const current = () => lifetime.current() && !owner.busy() && scope.current() && scopeRef.current.destination === group
            const target = settingsContent.current?.querySelector<HTMLElement>(`[data-settings-heading="${next}"]`)
            if (current() && canFocusSettingsTarget(target)) { target.scrollIntoView({ block: 'start' }); target.focus({ preventScroll: true }) }
            else if (trigger instanceof HTMLElement) reviewRequest.current = { destination: group, heading: next, trigger, current }
            return 'selected'
        }
        const previous = scopeRef.current.destination
        const trigger = document.activeElement
        if (!chooseDestination('providers')) return 'busy'
        if (previous !== 'providers' && trigger instanceof HTMLElement && settingsContent.current?.contains(trigger)) {
            const lifetime = owner.captureLifecycle()
            reviewRequest.current = { destination: 'providers', trigger, current: () => lifetime.current() }
        }
        return 'selected'
    }
    const editGeneral = (scope: GeneralSectionScope, update: (latest: Settings) => Settings): void => {
        const latest = scopeRef.current.draft
        if (latest && scope.canStart()) edit(update(latest))
    }
    /** Shows the field a problem belongs to; `fieldOnly` leaves focus on the trigger when it has none. */
    const reviewIssue = (issue: SettingsIssue, trigger: HTMLElement, fieldOnly = false): void => {
        const location = issue.location
        if (!location || !chooseDestination(location.destination)) return
        const latest = scopeRef.current.draft
        if (location.index !== undefined) {
            const id = location.destination === 'providers' ? latest?.providers[location.index]?.id : latest?.actions[location.index]?.id
            if (id) {
                if (location.destination === 'providers') chooseProvider(id)
                else if (location.destination === 'actions') chooseAction(id)
            }
        }
        if (issue.model !== undefined) chooseTestModel(issue.model)
        const lifetime = owner.captureLifecycle()
        reviewRequest.current = { destination: location.destination, field: issue.field, fieldOnly, trigger, current: () => lifetime.current() }
        setShownModel({ index: issue.model })
    }
    const appendModels = (selected: ReadonlySet<string>): AppendDiscoveredModelsResult => {
        const latest = scopeRef.current.draft
        const scope = getDiscoveryScope()
        const result = discovery.result()
        const current = latest?.providers.find(item => item.id === scope?.providerId)
        if (!latest || !current || !result || !readReady.current || !owner.current() || owner.busy()) return { kind: 'unchanged' }
        const appended = appendDiscoveredModels(current, result.modelIds, selected)
        if (appended.kind === 'added') edit({ ...latest, providers: latest.providers.map(item => item.id === current.id ? appended.provider : item) })
        return appended
    }
    const save = async (trigger: HTMLButtonElement): Promise<void> => {
        const latest = scopeRef.current.draft
        if (!latest || !readReady.current || !owner.current() || owner.busy()) return
        const parsed = settingsSchema.safeParse(latest)
        if (!parsed.success) {
            const issues = collectSettingsIssues(parsed.error.issues, latest)
            setError({ issues })
            const { destination: shown, providerId: shownProvider, actionId: shownAction } = scopeRef.current
            const here = issues.filter(issue => issue.location?.destination === shown)
            const selected = shown === 'providers' ? latest.providers.findIndex(item => item.id === shownProvider) : shown === 'actions' ? latest.actions.findIndex(item => item.id === shownAction) : undefined
            const first = here.find(issue => issue.location?.index === selected) ?? here[0]
            if (first) reviewIssue(first, trigger, true)
            return
        }
        // This page took the packaged models for unknown ones, so its edits may already lack their parameters.
        // It reads the catalog only when it opens, so trying again here cannot help.
        if (!packagedCatalog) { setError({ key: 'save.catalogMissing' }); return }
        const lease = beginMutation('save')
        if (!lease) return
        const attempt = focus.capture(trigger)
        setError(undefined)
        try {
            const next = await settings.save(parsed.data)
            if (!lease.current()) return
            adopt(next)
            focus.complete(attempt, () => canFocusSettingsTarget(trigger) ? trigger : currentNavigation())
        } catch (reason) {
            if (!lease.current()) return
            if (reason instanceof Error && reason.name === 'SettingsConflictError') markExternalChange(true)
            setError(isPublicErrorCarrier(reason) && reason.error.reason === 'packaged-catalog' ? { key: 'save.catalogFailed' } : { key: 'save.failed', reason })
            focus.complete(attempt, () => trigger)
        } finally {
            lease.release()
        }
    }
    const reload = async (trigger: HTMLButtonElement): Promise<void> => {
        const lease = beginMutation('reload')
        if (!lease) return
        const attempt = focus.capture(trigger)
        try {
            const next = await settings.load()
            if (!lease.current()) return
            adopt(next)
            focus.complete(attempt, currentNavigation)
        } catch (reason) {
            if (!lease.current()) return
            failRead({ key: 'load.reloadFailed', reason })
            focus.complete(attempt, () => trigger)
        } finally { lease.release() }
    }
    const beginReset = (): SettingsMutationLease | undefined => {
        const lease = beginMutation('reset')
        if (lease && !draft) resetFocus.current = focus.capture(document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined)
        return lease
    }
    // The worker answered a reset with the defaults; adopt them like a reload.
    const afterReset = (next: Settings): void => {
        if (!owner.current()) return
        adopt(next)
        setError(undefined)
        if (resetFocus.current) { focus.complete(resetFocus.current, currentNavigation); resetFocus.current = undefined }
    }
    // An imported settings block was saved by the worker; adopt its answer like a reload.
    const afterImport = (next: Settings): void => {
        if (!owner.current()) return
        adopt(next)
        setError(undefined)
    }
    const backupClients = useMemo(() => ({ settings, history, vocabulary, backup, lastBackup }), [settings, history, vocabulary, backup, lastBackup])
    // Only unreadable stored data gets the reset offer; a worker that does not answer is not a data problem.
    const unreadable = readError !== undefined && 'key' in readError && isPublicErrorCarrier(readError.reason) && readError.reason.error.reason === 'settings-unreadable'
    const chooseTestModel = (index: number): void => {
        const latest = scopeRef.current
        if (latest.destination !== 'providers' || !readReady.current || !owner.current() || owner.busy() || !selectedProvider(latest.draft, latest.providerId)?.models[index]) return
        probe.invalidate()
        scopeRef.current = { ...latest, testModel: index }
        setTestModel(index)
    }
    const stopTest = (trigger: HTMLButtonElement): void => {
        const attempt = focus.capture(trigger)
        if (probe.stop()) focus.complete(attempt, () => testButton.current)
    }
    const focusProject = (trigger: HTMLButtonElement, selector: string): void => {
        const attempt = focus.capture(trigger)
        focus.complete(attempt, () => settingsContent.current?.querySelector<HTMLElement>(selector))
    }
    const optionsDraft = (item: 'providers' | 'actions'): Settings | undefined => {
        const scope = scopeRef.current
        return scope.destination === item && readReady.current && owner.current() && !owner.busy() ? scope.draft : undefined
    }
    const addProvider = (trigger: HTMLButtonElement): void => {
        const latest = optionsDraft('providers')
        if (!latest || latest.providers.length >= 50) return
        const id = createId()
        focusProject(trigger, '#provider-vendor')
        // The connection below is OpenAI's, so the name is the one that choosing OpenAI would give.
        edit({ ...latest, providers: [...latest.providers, {
            id, name: t.t('vendor.openai'), protocol: 'openai-chat', dialect: 'standard', baseUrl: getDialectPreset('openai-chat', 'standard').defaultBaseUrl,
            apiKey: '', defaultModelId: '', models: [{ id: '', generationPreferences: { reasoning: { mode: 'provider-default' } } }],
        }] })
        chooseProvider(id)
    }
    const setDefaultProvider = (): void => {
        const latest = optionsDraft('providers')
        const selected = selectedProvider(latest, scopeRef.current.providerId)
        if (latest && selected && selected.id !== latest.defaultProviderId) edit({ ...latest, defaultProviderId: selected.id })
    }
    const removeProvider = (trigger: HTMLButtonElement): void => {
        const latest = optionsDraft('providers')
        const selected = selectedProvider(latest, scopeRef.current.providerId)
        if (!latest || !selected) return
        const providers = latest.providers.filter(item => item.id !== selected.id)
        focusProject(trigger, providers.length ? '[data-settings-item-picker]' : '[data-settings-add-item]')
        edit({ ...latest, providers })
    }
    const addAction = (trigger: HTMLButtonElement): void => {
        const latest = optionsDraft('actions')
        if (!latest || latest.actions.length >= MAX_ACTIONS) return
        const id = createId()
        focusProject(trigger, '[data-settings-item-name]')
        edit({ ...latest, actions: [...latest.actions, { id, kind: 'custom', name: t.t('actions.new'), outputRenderingFormat: 'inherit',
            systemTemplate: t.t('actions.newSystemTemplate'), userTemplate: t.t('actions.newUserTemplate'), overrides: [],
        }] })
        chooseAction(id)
    }
    const removeAction = (trigger: HTMLButtonElement): void => {
        const latest = optionsDraft('actions')
        const selected = selectedAction(latest, scopeRef.current.actionId)
        if (!latest || !selected || selected.id === 'translate') return
        focusProject(trigger, '[data-settings-item-picker]')
        edit({ ...latest, actions: latest.actions.filter(item => item.id !== selected.id) })
    }
    const moveAction = (id: string, target: string): void => {
        const latest = optionsDraft('actions')
        if (!latest || id === target) return
        const from = latest.actions.findIndex(item => item.id === id)
        const to = latest.actions.findIndex(item => item.id === target)
        const moved = latest.actions[from]
        if (!moved || to < 0) return
        const actions = [...latest.actions]
        actions.splice(from, 1)
        actions.splice(to, 0, moved)
        edit({ ...latest, actions })
    }

    const wordError = (failure: PageError | undefined): string => !failure || 'issues' in failure ? ''
        : failure.reason === undefined ? t.t(failure.key) : failureText(failure.reason, common, t.t(failure.key))
    const errorText = wordError(error)
    const readErrorText = wordError(readError)
    const issues = error && 'issues' in error ? error.issues : []
    const fieldIssues = new Map<string, string>()
    const locations = new Map<SettingsDestination, SettingsIssue>()
    for (const issue of issues) {
        const text = settingsIssueText(issue, t), previous = fieldIssues.get(issue.field)
        fieldIssues.set(issue.field, previous === undefined ? text : `${previous} ${text}`)
        if (issue.location && !locations.has(issue.location.destination)) locations.set(issue.location.destination, issue)
    }
    const issueLine = (issue: SettingsIssue): string => {
        const text = settingsIssueText(issue, t), { destination: page, index } = issue.location ?? {}
        if (!page) return text
        const provider = page === 'providers' && index !== undefined ? draft?.providers[index] : undefined, action = page === 'actions' && index !== undefined ? draft?.actions[index] : undefined
        const item = provider ? provider.name.trim() || t.t('providers.unnamed') : action ? displayActionName(action, locale).trim() : ''
        return t.t('issue.line', { name: item || t.t(settingsDestinationLabel(page)), problem: text })
    }
    const controlsDisabled = settingsBusy || !readReady.current
    const saveState = readError ? 'failed' : saving ? 'saving' : !draft ? 'loading' : issues.length ? 'invalid' : dirty ? 'unsaved' : 'saved'
    const saveMessage = { failed: 'load.statusFailed', saving: 'save.saving', loading: 'load.loading', invalid: 'save.invalid', unsaved: 'save.unsaved', saved: 'save.saved' } as const

    return <LocaleProvider locale={locale}><FieldIssuesProvider value={fieldIssues}>
        <div className="settings-shell ui-controls" ref={shell}>
            <header className="app-header">
                <div className="app-name"><span className="app-brand"><img className="app-icon" src="/icon/48.png" alt="" width={18} height={18} />Limid</span><span className="crumb" aria-hidden="true">/</span><h1>{t.t('header.title')}</h1></div>
                <div className="save-area">
                    <span className="save-state" data-state={saveState} role="status" aria-live="polite">{t.t(saveMessage[saveState], { count: issues.length })}</span>
                    <button type="button" className="primary" disabled={!dirty || controlsDisabled} onClick={event => void save(event.currentTarget)}>{t.t(saving ? 'save.saving' : 'save.button')}</button>
                </div>
            </header>
            <div className="settings-layout">
                <OptionsNavigation element={navigationElement} destination={destination} hasDraft={draft !== undefined && readError === undefined} disabled={controlsDisabled} general={general.view} issues={[...locations.keys()]} onChoose={chooseDestination} />
                <div className="settings-content-scroll" ref={settingsScroll}>
                    <main className="settings-content" ref={settingsContent}>
            {readError ? <div className="settings-title"><h2 tabIndex={-1}>{t.t('load.title')}</h2></div> : null}
                {readErrorText ? <div className="ui-card ui-card-padded stack settings-recovery">
                    <p role="alert">{readErrorText} {t.t('load.retained')}</p>
                    <div className="row"><button type="button" className="primary" disabled={settingsBusy} onClick={event => void reload(event.currentTarget)}><RefreshIcon />{t.t(dirty ? 'external.discard' : 'load.retry')}</button>
                        {probe.busy ? <button type="button" onClick={event => stopTest(event.currentTarget)}>{t.t('test.stop')}</button> : null}
                        {discovery.busy ? <button type="button" onClick={() => discovery.cancel()}>{t.t('provider.discoveryCancel')}</button> : null}
                    </div>
                    {unreadable && draft ? <><p>{t.t('load.unreadable')}</p><ResetSettingsControl settings={settings} onReset={afterReset} beginReset={beginReset} isDisabled={owner.busy} disabled={settingsBusy} /></> : null}
                </div> : null}
            {!readError && (issues.length || errorText || externalChange) ? <div ref={problemCard} className="ui-card ui-card-padded stack settings-recovery settings-problem" data-tone={issues.length || errorText ? 'danger' : undefined}>
                {errorText ? <p role="alert">{errorText}</p> : null}
                {issues.length ? <div className="settings-issues">
                    <div role="alert">
                        <p>{t.t('issue.title')}</p>
                        <ul>{issues.slice(0, SHOWN_ISSUES).map(issue => <li key={`${issue.field} ${issue.reason ?? issue.message}`}>{issueLine(issue)}</li>)}</ul>
                        {issues.length > SHOWN_ISSUES ? <p className="hint">{t.t('issue.more', { count: issues.length - SHOWN_ISSUES })}</p> : null}
                    </div>
                    {locations.size ? <div className="row review-actions">
                        {[...locations].map(([page, issue]) => <button type="button" className="small" key={page} disabled={controlsDisabled} onClick={event => reviewIssue(issue, event.currentTarget)}>{page === destination ? t.t('general.reviewHere') : t.t('general.review', { group: t.t(settingsDestinationLabel(page)) })}</button>)}
                    </div> : null}
                </div> : null}
                {externalChange ? <div className="row"><span role="alert">{t.t('external.changed')}</span><button type="button" disabled={settingsBusy} onClick={event => void reload(event.currentTarget)}><RefreshIcon />{t.t('external.discard')}</button></div> : null}
            </div> : null}
            {!draft ? <div className="settings-loading stack">
                {!readError ? <p role="status">{t.t('load.loading')}</p> : null}
                {unreadable ? <div className="ui-card ui-card-padded stack"><p>{t.t('load.unreadable')}</p><ResetSettingsControl settings={settings} onReset={afterReset} beginReset={beginReset} isDisabled={owner.busy} disabled={settingsBusy} /></div> : null}
            </div> : <div className="settings-panels" hidden={readError !== undefined}>
                    {destination === 'providers' ? <section data-settings-panel="providers" aria-labelledby="settings-providers-heading">
                        <div className="settings-title"><h2 id="settings-providers-heading" data-settings-heading="providers" tabIndex={-1}>{t.t('providers.title')}{capabilitiesExpanded || discovery.phase ? <span aria-hidden="true">{t.t(capabilitiesExpanded ? 'providers.capabilitiesSuffix' : 'providers.discoverySuffix')}</span> : null}</h2></div>
                        <fieldset className="borderless stack settings-editor" disabled={controlsDisabled}>
                            <div className="project-manager ui-card">
                                {provider ? <label className="field project-picker"><span className="sr-only">{t.t('providers.choose')}</span>
                                    <PageSelect label={t.t('providers.choose')} data-settings-item-picker value={provider.id}
                                        disabled={controlsDisabled} scope={owner} canStart={() => canStart() && owner.current() && !owner.busy()}
                                        onChange={chooseProvider}
                                        options={draft.providers.map(item => ({ value: item.id, label: (item.name || t.t('providers.unnamed')) + (item.id === draft.defaultProviderId ? t.t('providers.default') : '') + (isApiKeyMissing(item) ? t.t('providers.keyMissing') : '') }))} />
                                </label> : null}
                                <div className="project-actions"><button type="button" data-settings-add-item className={provider ? 'quiet' : 'primary'} disabled={draft.providers.length >= 50} onClick={event => addProvider(event.currentTarget)}><PlusIcon />{t.t('providers.add')}</button>
                                {provider ? <><button type="button" className="quiet" disabled={provider.id === draft.defaultProviderId} onClick={setDefaultProvider}>{t.t('providers.setDefault')}</button><button type="button" className="quiet danger" onClick={event => removeProvider(event.currentTarget)}><TrashIcon />{t.t('providers.delete')}</button></> : null}</div>
                            </div>
                            {provider ? <>
                                <section className="stack" aria-label={t.t('providers.editor')}>
                                    <ProviderEditor key={provider.id} provider={provider} catalog={catalog} catalogs={catalogs} onChange={updateProvider} discovery={discovery} appendModels={appendModels} disabled={controlsDisabled} scope={owner} canStart={() => canStart() && owner.current() && !owner.busy() && scopeRef.current.destination === 'providers'}
                                        onCapabilitiesExpanded={expanded => { if (owner.current() && readReady.current && scopeRef.current.destination === 'providers' && selectedProvider(scopeRef.current.draft, scopeRef.current.providerId)?.id === provider.id) setCapabilitiesExpanded(expanded) }}
                                        credentialEpoch={credentialEpoch} shownModel={shownModel} onModelChange={chooseTestModel} connectionTest={<ProviderConnectionTest disabled={controlsDisabled} scope={owner} canStart={() => canStart() && owner.current() && !owner.busy() && scopeRef.current.destination === 'providers'} probe={probe} provider={provider} modelIndex={modelForTest(provider, testModel)} runButton={testButton} onChooseModel={chooseTestModel} onStop={stopTest} />} />
                                </section>
                            </> : <div className="ui-card ui-card-padded stack provider-empty"><h3>{t.t('providers.connectTitle')}</h3><p className="hint">{t.t('providers.connectBody')}</p></div>}
                            <CatalogSection catalog={catalog} packaged={packagedCatalog} canStart={() => canStart() && owner.current() && !owner.busy() && scopeRef.current.destination === 'providers'} />
                        </fieldset>
                    </section> : null}
                    {destination === 'actions' ? <ActionSettingsPage scope={owner} canStart={() => canStart() && owner.current() && !owner.busy() && scopeRef.current.destination === 'actions'} actions={draft.actions} selected={action} providers={draft.providers} catalogs={catalogs} disabled={controlsDisabled}
                        canRestore={missingActions.length > 0 && restoreSlotsNeeded === 0} restoreSlotsNeeded={restoreSlotsNeeded} onSelect={chooseAction} onAdd={addAction}
                        onEdit={updateAction} onRemove={removeAction} onRestore={restoreActions} onMove={moveAction} /> : null}
                    {general.view.visited.length ? <GeneralSettingsPage key={general.navigation.key} navigation={general.navigation} view={general.view} draft={draft} catalogs={catalogs} dirty={dirty} disabled={controlsDisabled}
                        onEdit={editGeneral} settings={settings} history={history} vocabulary={vocabulary} speech={speech} backup={backupClients} sync={sync} consent={consent} about={about} backupOptions={backupOptions}
                        beginReset={beginReset} beginSettingsImport={() => beginMutation('import')} isDisabled={owner.busy} onReset={afterReset} onSettingsImported={afterImport}
                        onOpenBackup={() => { showDestination.current('data') }} onOpenShortcuts={() => openShortcuts?.()} /> : null}
            </div>}
                    </main>
                </div>
            </div>
        </div>
    </FieldIssuesProvider></LocaleProvider>
}
