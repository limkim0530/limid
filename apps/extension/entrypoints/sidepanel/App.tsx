import {
    countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, normalizeContextualLookupRange, sameContextualLookup, workbenchSessionKey, workbenchSessionSchema,
    type ContextualLookupRange, type Handoff, type HistoryItemV1, type VocabularyItemV1, type WorkbenchSession, type WorkbenchSettings, type WorkbenchSnapshot,
} from '@limid/contracts'
import { isVocabularyGenerationAction, parseVocabularyGenerationTerms } from '@limid/core/vocabulary-generation'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ImageDialog } from './ImageDialog'
import { applyTheme } from '../../src/features/appearance/apply-theme'
import type { SavedAppearance } from '../../src/features/appearance/saved-appearance'
import { applyAppearance } from '../../src/features/appearance/apply-appearance'
import { applyBackgroundTint } from '../../src/features/appearance/background-tint'
import { DEFAULT_UI_APPEARANCE } from '../../src/features/appearance/appearance-values'
import { BackupReminderNotice } from '../../src/features/backup-reminder/BackupReminderNotice'
import { useBackupReminder } from '../../src/features/backup-reminder/use-backup-reminder'
import { HistoryPanel } from '../../src/features/history/HistoryPanel'
import { useSettingsReadOwner } from '../../src/features/settings/settings-read-owner'
import { useSettingsFocus } from '../../src/features/settings/use-settings-focus'
import { resolveSpeechLanguage, sourceSpeechLanguage } from '../../src/features/speech/speech-language'
import { useSpeech, type SpeechOperation } from '../../src/features/speech/use-speech'
import { useInlineResultSpeech } from '../../src/features/speech/use-inline-result-speech'
import { useTranslation, type TranslationViewState } from '../../src/features/translation/use-translation'
import { collectSourceLanguage } from '../../src/features/vocabulary/collect-language'
import { useCollect } from '../../src/features/vocabulary/use-collect'
import { VocabularyPanel, type VocabularySettingsScope } from '../../src/features/vocabulary/VocabularyPanel'
import type { VocabularyGenerationSelection } from '../../src/features/vocabulary/use-vocabulary-generation'
import { sameTask } from '../../src/features/workbench/navigation'
import { reconcileSelection } from '../../src/features/workbench/reconcile-selection'
import { differsFromSettings, settingsDefaults } from '../../src/features/workbench/settings-defaults'
import { navigationShortcut } from '../../src/features/workbench/shortcuts'
import { installSideButtonNavigation } from '../../src/features/session-navigation/navigation-events'
import { fromHistoryItem, fromWorkbenchSnapshot, workbenchForm, type WorkbenchEntry, type WorkbenchForm } from '../../src/features/workbench/snapshot'
import { useWorkbenchSession } from '../../src/features/workbench/use-workbench-session'
import { useWorkbenchHandoff } from '../../src/features/workbench/use-workbench-handoff'
import { useWorkbenchDefaults } from '../../src/features/workbench/use-workbench-defaults'
import { ResultLanguage } from '../../src/features/translation/ResultLanguage'
import type { RecordOpenScope } from '../../src/features/workbench/use-record-details'
import { WorkbenchNavigation } from '../../src/features/workbench/WorkbenchNavigation'
import { TaskOptionsDisclosure } from '../../src/features/workbench/TaskOptionsDisclosure'
import { useWordHover } from '../../src/features/word-hover/use-word-hover'
import { WorkbenchResult } from '../../src/features/workbench/WorkbenchResult'
import { resultSpeechText } from '../../src/features/translation/result-speech-text'
import { ResultToolbar } from '../../src/features/workbench/ResultToolbar'
import { ContextualLookupControls } from '../../src/features/workbench/ContextualLookupControls'
import { useContextualLookupUi } from '../../src/features/contextual-lookup/use-contextual-lookup-ui'
import { bindLookupCandidateBoundary } from '../../src/features/contextual-lookup/lookup-candidate-boundary'
import type { ContextualLookupUiHandle, LookupTicket } from '../../src/features/contextual-lookup/contextual-lookup-ui-api'
import { ResultSelectionControls } from '../../src/features/contextual-lookup/ResultSelectionControls'
import { resultSelectionInput } from '../../src/features/translation/result-selection-input'
import { describeError, failureText, warningText } from '../../src/i18n/describe-error'
import { languageName, languageOptions } from '../../src/i18n/language-names'
import { displayActionName } from '../../src/i18n/action-names'
import { readUiLanguage, resolveLocale } from '../../src/i18n/locale'
import { commonMessages } from '../../src/i18n/messages/common'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { LocaleProvider, useDocumentLocale, useMessages } from '../../src/i18n/react'
import type { BackupReminderClient } from '../../src/platform/chrome/runtime/backup-reminder-client'
import type { HistoryClient } from '../../src/platform/chrome/runtime/history-client'
import type { ProviderOptionsNavigator, ProviderOptionsResult } from '../../src/platform/chrome/runtime/options-provider-navigation'
import type { RuntimeRequestClient } from '../../src/platform/chrome/runtime/runtime-request-client'
import type { TranslationPortClient } from '../../src/platform/chrome/runtime/translation-port-client'
import type { VocabularyClient } from '../../src/platform/chrome/runtime/vocabulary-client'
import type { WorkbenchClient } from '../../src/platform/chrome/runtime/workbench-client'
import type { SpeechSynthesizer } from '../../src/platform/web-speech/web-speech-synthesizer'
import { observeInputModality } from '../../src/ui/input-modality'
import { SaveButton, SpeakButton } from '../../src/ui/buttons'
import { ChevronRightIcon, CloseIcon, ForwardIcon, GearIcon, ImageIcon, ScanTextIcon } from '../../src/ui/icons'
import { PageSelect } from '../../src/ui/page-controls/PageSelect'

const EMPTY: WorkbenchSnapshot = { text: '', sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' }, result: '', outputRenderingFormat: 'inherit', status: 'idle', actionId: 'translate' }

type View = 'workspace' | 'history' | 'vocabulary'

function reconcileForm(form: WorkbenchForm, settings: WorkbenchSettings): { form: WorkbenchForm; changed: boolean } {
    const next = reconcileSelection({ ...form, result: '', outputRenderingFormat: 'inherit', status: 'idle' }, settings)
    return { form: workbenchForm(next.snapshot), changed: next.changed }
}

/** Message keys for notices and errors, resolved at render time so a language change re-translates them. */
type PanelKey = keyof typeof sidepanelMessages.en

interface PanelCopyLifecycle {
    workbench: WorkbenchClient
    translation: TranslationPortClient
}
interface PanelCopyOperation {
    lifecycle: PanelCopyLifecycle
    workbenchLifecycle: { current(): boolean }
    taskToken: number
    input: TranslationViewState['input']
    text: string
}
interface PanelCopyFeedback {
    operation: PanelCopyOperation
    kind: 'copied' | 'unavailable'
}

interface PanelLookupCandidate {
    element: HTMLTextAreaElement
    sourceText: string
    range: ContextualLookupRange
    lifecycle: PanelCopyLifecycle
    workbenchLifecycle: { current(): boolean }
    taskToken: number
    input: TranslationViewState['input']
}

interface PanelGenerationCandidate {
    selection: VocabularyGenerationSelection
    form: WorkbenchForm
    original: WorkbenchForm
    input: TranslationViewState['input']
    lifecycle: PanelCopyLifecycle
    vocabulary: VocabularyClient
    workbenchLifecycle: { current(): boolean }
    taskToken: number
    configuration: WorkbenchSettings
    providerName: string
    modelId: string
}

export interface AppProps {
    workbench: WorkbenchClient
    runtime: RuntimeRequestClient
    providersNavigation?: ProviderOptionsNavigator
    translation: TranslationPortClient
    history: HistoryClient
    vocabulary: VocabularyClient
    speech: SpeechSynthesizer
    /** Suggests a backup when the last one is old. */
    backupReminder?: BackupReminderClient
    /** Browser UI language; defaults to `chrome.i18n.getUILanguage()`. */
    uiLanguage?: string
    /** The look shown until the settings arrive; defaults to the browser's language and theme. */
    savedAppearance?: SavedAppearance
}

export function App({ workbench, runtime, providersNavigation, translation, history, vocabulary, speech, backupReminder, uiLanguage, savedAppearance }: AppProps) {
    const backup = useBackupReminder(backupReminder)
    const surface = useRef<HTMLElement>(null)
    useLayoutEffect(() => { if (surface.current) return observeInputModality(surface.current) }, [])
    const [settings, setSettings] = useState<WorkbenchSettings>()
    const [ready, setReady] = useState(false)
    const [pending, setPending] = useState<Handoff>()
    const [error, setError] = useState<{ key: PanelKey; reason?: unknown } | undefined>()
    const [configurationError, setConfigurationError] = useState<{ key: PanelKey; reason?: unknown } | undefined>()
    const [bootstrapError, setBootstrapError] = useState<{ key: PanelKey; reason?: unknown } | undefined>()
    const { owner } = useSettingsReadOwner(workbench)
    const readDefaultsSettings = useRef<(() => void) | undefined>(undefined)
    const settingsReadFailed = useRef(false)
    const retireDefaults = useRef<(() => void) | undefined>(undefined)
    const inlineDefaultsButton = useRef<HTMLButtonElement>(null)
    const defaultsStatusId = useId()
    const settingsErrorId = useId()
    const [copyFeedback, setCopyFeedback] = useState<PanelCopyFeedback>()
    const [copyLifecycle, setCopyLifecycle] = useState<PanelCopyLifecycle>()
    const [activePopover, setActivePopover] = useState<'task' | 'result'>()
    const activePopoverRef = useRef<'task' | 'result' | undefined>(undefined)
    const taskOptionsOpen = activePopover === 'task'
    const taskOptionsVisible = useRef(false)
    const [providerOptionsStatus, setProviderOptionsStatus] = useState<'opening' | 'busy' | 'failed'>()
    const providerOptionsOperation = useRef<{ current(): boolean; abort(): void } | undefined>(undefined)
    const vocabularyOptionsOperation = useRef<{ current(): boolean; abort(): void } | undefined>(undefined)
    const [vocabularyOptionsStatus, setVocabularyOptionsStatus] = useState<'opening' | 'busy' | 'failed'>()
    const providerOptionsSource = useMemo(() => ({ runtime, providersNavigation }), [runtime, providersNavigation])
    const providerOptionsSourceRef = useRef(providerOptionsSource)
    providerOptionsSourceRef.current = providerOptionsSource
    const providerOptionsFocus = useSettingsFocus(providerOptionsSource)
    const retireProviderOptions = useCallback(() => { providerOptionsOperation.current?.abort(); providerOptionsOperation.current = undefined; setProviderOptionsStatus(undefined) }, [])
    const retireVocabularyOptions = useCallback(() => { vocabularyOptionsOperation.current?.abort(); vocabularyOptionsOperation.current = undefined; setVocabularyOptionsStatus(undefined) }, [])
    const changeTaskOptionsOpen = useCallback((next: boolean) => {
        taskOptionsVisible.current = next
        if (!next) retireProviderOptions()
        if (next) { activePopoverRef.current = 'task'; setActivePopover('task') }
        else if (activePopoverRef.current === 'task') { activePopoverRef.current = undefined; setActivePopover(undefined) }
    }, [retireProviderOptions])
    const changeResultOptionsOpen = useCallback((next: boolean) => {
        if (next) {
            taskOptionsVisible.current = false
            retireProviderOptions()
            activePopoverRef.current = 'result'
            setActivePopover('result')
        } else if (activePopoverRef.current === 'result') { activePopoverRef.current = undefined; setActivePopover(undefined) }
    }, [retireProviderOptions])
    const closePopovers = useCallback(() => {
        taskOptionsVisible.current = false
        retireProviderOptions()
        activePopoverRef.current = undefined
        setActivePopover(undefined)
    }, [retireProviderOptions])
    useLayoutEffect(() => {
        retireProviderOptions()
        retireVocabularyOptions()
        return () => { providerOptionsOperation.current?.abort(); vocabularyOptionsOperation.current?.abort(); providerOptionsOperation.current = undefined; vocabularyOptionsOperation.current = undefined }
    }, [providerOptionsSource, retireProviderOptions, retireVocabularyOptions])
    const [view, setView] = useState<View>('workspace')
    const viewRef = useRef(view)
    viewRef.current = view
    useLayoutEffect(() => { if (view !== 'vocabulary') retireVocabularyOptions() }, [view, retireVocabularyOptions])
    const generationCandidateRef = useRef<PanelGenerationCandidate | undefined>(undefined)
    const resultHeading = useRef<HTMLHeadingElement>(null)
    const generationFocus = useRef<{ token: number; lifecycle: { current(): boolean } } | undefined>(undefined)
    const clearGenerationCandidate = useCallback((): void => { generationCandidateRef.current = undefined }, [])
    const generationSource = useRef({ workbench, translation, vocabulary })
    generationSource.current = { workbench, translation, vocabulary }
    const [speakingWordId, setSpeakingWordId] = useState('')
    const [sourceSpeechKind, setSourceSpeechKind] = useState<'original' | 'selected'>('original')
    const speakingWordRef = useRef('')
    const sourceSpeechKindRef = useRef<'original' | 'selected'>('original')
    const [wordOperation, setWordOperation] = useState<SpeechOperation>()
    const wordOperationRef = useRef<SpeechOperation | undefined>(undefined)
    const wordRoot = useRef<HTMLDivElement>(null)
    const dismissWords = useRef<(() => void) | undefined>(undefined)
    const retireWords = useRef<(() => void) | undefined>(undefined)
    const retireInline = useRef<(() => void) | undefined>(undefined)
    const [lookupCandidate, setLookupCandidate] = useState<PanelLookupCandidate>()
    const lookupCandidateRef = useRef<PanelLookupCandidate | undefined>(undefined)
    const lookupGroup = useRef<HTMLDivElement | null>(null)
    const lookupCancel = useRef<HTMLButtonElement | null>(null)
    const lookupSubmit = useRef<HTMLButtonElement | null>(null)
    const lookupTranslate = useRef<HTMLButtonElement | null>(null)
    const lookupCandidateSlot = useRef<HTMLDivElement | null>(null)
    const lookupBoundary = useRef<ReturnType<typeof bindLookupCandidateBoundary> | undefined>(undefined)
    const autoLookupSlot = useRef<HTMLDivElement | null>(null)
    const cancelLookupUi = useRef<(() => void) | undefined>(undefined)
    const resultUi = useRef<ContextualLookupUiHandle | undefined>(undefined)
    const cancelLookup = useCallback((): void => { cancelLookupUi.current?.(); resultUi.current?.cancelPending() }, [])
    const clearLookupCandidate = useCallback((): void => { cancelLookupUi.current?.(); lookupCandidateRef.current = undefined; setLookupCandidate(undefined) }, [])
    const windowId = useRef<number | undefined>(undefined)
    const pendingRef = useRef(pending)
    const pendingChanges = useRef(0)
    const input = useRef<HTMLTextAreaElement | null>(null)
    const navigationArea = useRef<HTMLElement>(null)
    const workspace = useRef<HTMLElement | null>(null)
    const workspaceBody = useRef<HTMLDivElement>(null)
    const workspaceOverlay = useRef<HTMLDivElement>(null)
    const composing = useRef(false)
    const [isComposing, setIsComposing] = useState(false)
    const focusInput = useRef(false)
    const resetCollect = useRef<(() => void) | undefined>(undefined)
    const settingsRef = useRef(settings)
    const readyRef = useRef(false)
    const panelActive = useRef(false)
    const copySource = useRef({ workbench, translation })
    // Reject old handlers and terminals even before the previous passive effects are cleaned up.
    copySource.current = { workbench, translation }
    const activeCopyLifecycle = useRef<PanelCopyLifecycle | undefined>(undefined)
    const copyOperation = useRef<PanelCopyOperation | undefined>(undefined)
    const run = useTranslation(translation)
    const { getState } = run
    const reader = useSpeech(speech, settings?.speech)
    const imageButton = useRef<HTMLButtonElement>(null)
    const imageTask = useRef<(() => boolean) | undefined>(undefined)
    const [imageOpen, setImageOpen] = useState(false)
    const dismissImage = useCallback(() => {
        imageTask.current = undefined
        setImageOpen(false)
    }, [])
    const session = useWorkbenchSession({
        client: workbench, run, initialForm: EMPTY, keepCompletedResultOnEdit: true,
        onTaskChange: () => {
            dismissImage()
            resultUi.current?.cancelPending()
            retireDefaults.current?.()
            retireProviderOptions()
            changeResultOptionsOpen(false)
            retireWords.current?.()
            retireInline.current?.()
            reader.stop()
            sourceSpeechKindRef.current = 'original'
            speakingWordRef.current = ''
            wordOperationRef.current = undefined
            setWordOperation(undefined)
            setSourceSpeechKind('original')
            clearLookupCandidate()
            clearGenerationCandidate()
            setSpeakingWordId('')
            copyOperation.current = undefined
            setCopyFeedback(undefined)
            setError(undefined)
            resetCollect.current?.()
        },
        onSaveFailure: () => setError({ key: 'notice.draftNotSaved' }),
    })
    const { form, initialize, reconcile, getForm, getToken, isCurrent, pauseSaving, resumeSaving, open, navigate } = session
    const handoff = useWorkbenchHandoff({ client: workbench, owner, ready,
        getWindow: () => windowId.current, getPending: () => pendingRef.current, getSequence: () => pendingChanges.current,
        updatePending: next => { pendingRef.current = next; setPending(next) }, getToken, isCurrent, pauseSaving, resumeSaving,
        beforeReceive: () => { dismissImage(); retireDefaults.current?.(); closePopovers(); retireWords.current?.(); retireInline.current?.(); clearLookupCandidate() },
        acceptSnapshot: snapshot => {
            const entry = fromWorkbenchSnapshot(snapshot), config = settingsRef.current
            const reconciled = config ? reconcileForm(entry.form, config) : { form: entry.form, changed: false }
            open({ ...entry, form: reconciled.form }, true)
            // The page asked for a model that is gone. Nothing is sent yet, so say which choice changed.
            if (entry.form.providerId && reconciled.form.providerId && (entry.form.providerId !== reconciled.form.providerId || entry.form.modelId !== reconciled.form.modelId)) setError({ key: 'notice.modelReplaced' })
            viewRef.current = 'workspace'; setView('workspace')
        },
    })
    const { takingRef } = handoff
    const taking = handoff.taking
    const awaitingHandoffTruth = handoff.failure?.uncertain === true
    const defaultsSource = useMemo(() => ({ workbench, translation }), [workbench, translation])
    const defaultsDifferent = settings ? differsFromSettings(form, settings) : false
    const defaultsEligible = (): boolean => panelActive.current && owner.current() && readyRef.current && viewRef.current === 'workspace'
        && copySource.current.workbench === workbench && copySource.current.translation === translation
        && !takingRef.current && !composing.current && session.canApplyDefaults()
    const defaults = useWorkbenchDefaults({ source: defaultsSource, owner, getWindow: () => windowId.current, getToken, isCurrent,
        eligible: defaultsEligible, different: defaultsDifferent,
        readSettings: () => { if (!readDefaultsSettings.current) return false; readDefaultsSettings.current(); return true },
        apply: next => {
            const current = getForm(), selection = settingsDefaults(next)
            if (current.wordLookup === 'details' && (!selection.providerId || !selection.modelId)) return 'unavailable'
            const fallback = reconcileForm(current, next)
            if (!differsFromSettings(current, next)) {
                if (fallback.changed) reconcile(fallback.form)
                return 'current'
            }
            return session.applyDefaults(workbenchForm({ ...fallback.form, ...selection })) ? 'applied' : 'unavailable'
        },
    })
    retireDefaults.current = defaults.retire
    const { accept: acceptDefaults, fail: failDefaults } = defaults
    const isCurrentGenerationCandidate = (candidate: PanelGenerationCandidate): boolean =>
        candidate.selection.current() && candidate.workbenchLifecycle.current() && viewRef.current === 'vocabulary'
        && candidate.lifecycle === activeCopyLifecycle.current && candidate.configuration === settingsRef.current
        && generationSource.current.workbench === candidate.lifecycle.workbench && generationSource.current.translation === candidate.lifecycle.translation
        && generationSource.current.vocabulary === candidate.vocabulary && isCurrent(candidate.taskToken)
        && sameTask(candidate.original, getForm()) && candidate.input === getState().input
    const copyTaskToken = getToken()
    const lookupUiOwner = useMemo(() => ({}), [workbench, translation, copyTaskToken, form.text])
    const lookupOwnerRef = useRef(lookupUiOwner)
    lookupOwnerRef.current = lookupUiOwner
    useLayoutEffect(() => {
        const field = input.current, submit = lookupSubmit.current, slot = lookupCandidateSlot.current
        if (!field || !submit || !slot || view !== 'workspace') return
        const boundary = bindLookupCandidateBoundary(field, submit, slot,
            () => lookupOwnerRef.current === lookupUiOwner && input.current === field && viewRef.current === 'workspace', clearLookupCandidate,
            ...[lookupTranslate.current, lookupCancel.current].filter(button => button !== null))
        lookupBoundary.current = boundary
        return () => { boundary.retire(); if (lookupBoundary.current === boundary) lookupBoundary.current = undefined }
    }, [lookupUiOwner, view, clearLookupCandidate])
    const cancelOriginalSelection = (): void => {
        lookupBoundary.current?.clear()
        input.current?.focus({ preventScroll: true })
    }
    const isCurrentLookupCandidate = (candidate: PanelLookupCandidate): boolean =>
        activeCopyLifecycle.current === candidate.lifecycle && candidate.workbenchLifecycle.current()
        && copySource.current.workbench === candidate.lifecycle.workbench && copySource.current.translation === candidate.lifecycle.translation
        && candidate.element === input.current && isCurrent(candidate.taskToken)
        && candidate.sourceText === getForm().text && candidate.input === getState().input
    const currentCandidate = lookupCandidate && isCurrentLookupCandidate(lookupCandidate) ? lookupCandidate : undefined
    const isCurrentCopy = useCallback((operation: PanelCopyOperation): boolean => {
        const current = getState()
        return activeCopyLifecycle.current === operation.lifecycle && operation.workbenchLifecycle.current()
            && copySource.current.workbench === operation.lifecycle.workbench && copySource.current.translation === operation.lifecycle.translation
            && isCurrent(operation.taskToken) && copyOperation.current === operation
            && current.input === operation.input && current.text === operation.text
    }, [getState, isCurrent])
    const copyStatus = copyFeedback && isCurrentCopy(copyFeedback.operation) ? copyFeedback.kind : undefined
    const inlineSource = useMemo(() => ({ workbench, translation, speech }), [workbench, translation, speech])
    const inlineOwner = useMemo(() => {
        const lifetime = owner.captureLifecycle()
        return { current: (): boolean => !!copyLifecycle && activeCopyLifecycle.current === copyLifecycle && lifetime.current()
            && copySource.current.workbench === workbench && copySource.current.translation === translation
            && copyLifecycle.workbench === workbench && copyLifecycle.translation === translation && isCurrent(copyTaskToken)
            && readyRef.current && !takingRef.current && !composing.current && viewRef.current === 'workspace' }
    }, [copyLifecycle, owner, workbench, translation, copyTaskToken, isCurrent])
    const inlineSpeech = useInlineResultSpeech({ reader, result: run.state, getState, source: inlineSource, owner: inlineOwner,
        disabled: !ready || taking || isComposing || view !== 'workspace',
        onStart: () => {
            speakingWordRef.current = ''
            wordOperationRef.current = undefined
            sourceSpeechKindRef.current = 'original'
            setSpeakingWordId('')
            setWordOperation(undefined)
            setSourceSpeechKind('original')
        },
    })
    retireInline.current = inlineSpeech.retire
    const stopVocabularyReading = useCallback((id?: string) => {
        const operation = wordOperationRef.current
        if (!operation || (id !== undefined && id !== speakingWordRef.current)) return
        wordOperationRef.current = undefined
        speakingWordRef.current = ''
        setWordOperation(undefined)
        setSpeakingWordId('')
        reader.stop(operation)
    }, [reader.stop])
    useLayoutEffect(() => { stopVocabularyReading() }, [vocabulary, stopVocabularyReading])

    useLayoutEffect(() => {
        closePopovers()
        const current = { workbench, translation }
        activeCopyLifecycle.current = current
        panelActive.current = true
        const hide = (): void => { if (activeCopyLifecycle.current === current) { panelActive.current = false; dismissImage(); retireDefaults.current?.() } }
        window.addEventListener('pagehide', hide)
        copyOperation.current = undefined
        setCopyFeedback(undefined)
        // Buttons capture the activated identity instead of borrowing a later setup's lifetime.
        setCopyLifecycle(current)
        return () => {
            window.removeEventListener('pagehide', hide)
            if (activeCopyLifecycle.current !== current) return
            panelActive.current = false
            activeCopyLifecycle.current = undefined
            copyOperation.current = undefined
        }
    }, [workbench, translation, closePopovers, dismissImage])
    useLayoutEffect(() => {
        const operation = copyOperation.current
        // A same-tick delta followed by Copy already owns the new text; only retire mismatches.
        if (operation && !isCurrentCopy(operation)) {
            copyOperation.current = undefined
            setCopyFeedback(undefined)
        }
        if (!input.current && composing.current) { composing.current = false; setIsComposing(false) }
        const candidate = lookupCandidateRef.current
        if (candidate && !isCurrentLookupCandidate(candidate)) clearLookupCandidate()
        const writing = generationCandidateRef.current
        if (writing && !isCurrentGenerationCandidate(writing)) clearGenerationCandidate()
        if (generationFocus.current && view === 'workspace') {
            const intent = generationFocus.current
            generationFocus.current = undefined
            if (intent.lifecycle.current() && isCurrent(intent.token)) resultHeading.current?.focus()
        }
    })
    // Theme and language from the workbench projection; settings changes re-read them above.
    const [initialAppearance] = useState(() => savedAppearance?.read() ?? DEFAULT_UI_APPEARANCE)
    const { theme, language, fontSize, density, accentColor, cardOpacity, backgroundTint } = settings?.appearance ?? initialAppearance
    useEffect(() => {
        applyTheme(document.documentElement, theme)
    }, [theme])
    useEffect(() => {
        applyAppearance(document.documentElement, { fontSize, density, accentColor, cardOpacity })
    }, [fontSize, density, accentColor, cardOpacity])
    useEffect(() => {
        applyBackgroundTint(document.documentElement, accentColor, backgroundTint)
    }, [accentColor, backgroundTint])
    const browserLanguage = useMemo(() => uiLanguage ?? readUiLanguage(), [uiLanguage])
    const locale = resolveLocale(language, browserLanguage)
    const common = useMessages(commonMessages, locale)
    const t = useMessages(sidepanelMessages, locale)
    useDocumentLocale(locale, t.t('doc.title'))
    const languages = useMemo(() => languageOptions(locale), [locale])
    const { cancel } = run
    const collect = useCollect(vocabulary, {
        term: run.state.input?.contextualLookup ? run.state.input.text.slice(run.state.input.contextualLookup.start, run.state.input.contextualLookup.end) : form.text,
        description: run.state.text,
        ready: run.state.status === 'completed' && (run.state.input?.text ?? form.text) === form.text
            && sameContextualLookup(run.state.input?.contextualLookup, form.contextualLookup),
        sourceLanguage: collectSourceLanguage(run.state, form.sourceLanguage),
        targetLanguage: run.state.language?.targetLanguage ?? (run.state.input?.targetLanguage === 'auto' ? undefined : run.state.input?.targetLanguage) ?? 'zh-Hans',
        taskVersion: session.taskVersion,
    })
    resetCollect.current = collect.reset
    const updatePending = useCallback((next: Handoff | undefined): void => { pendingRef.current = next; setPending(next) }, [])

    useLayoutEffect(() => {
        pauseSaving()
        windowId.current = undefined
        settingsRef.current = undefined
        readyRef.current = false
        pendingChanges.current = 0
        setSettings(undefined)
        setReady(false)
        setConfigurationError(undefined)
        settingsReadFailed.current = false
        setBootstrapError(undefined)
        setError(undefined)
        updatePending(undefined)
    }, [owner, pauseSaving, updatePending])
    useEffect(() => {
        const lifecycle = owner.captureLifecycle()
        let saved: WorkbenchSession | undefined
        let sessionPendingSequence = 0
        let latestSettingsReady = false
        let initialized = false
        const initializeLatest = (): void => {
            const config = settingsRef.current
            const id = windowId.current
            if (!lifecycle.current() || initialized || !latestSettingsReady || !config || !saved || id === undefined) return
            initialized = true
            const initial = saved.draft ?? { ...EMPTY, ...config.translation }
            const entry = fromWorkbenchSnapshot(initial)
            const reconciled = reconcileForm(entry.form, config)
            initialize(id, { ...entry, form: reconciled.form })
            if (pendingChanges.current === sessionPendingSequence) updatePending(saved.pending)
            readyRef.current = true
            setReady(true)
        }
        const updateSettings = (explicit = false): void => {
            if (!lifecycle.current() || !panelActive.current) return
            const ticket = owner.beginRead()
            latestSettingsReady = false
            void workbench.settings().then((next) => {
                if (!ticket.current() || !panelActive.current) return
                cancelLookup()
                settingsRef.current = next
                latestSettingsReady = true
                setSettings(next)
                savedAppearance?.write(next.appearance)
                setConfigurationError(undefined)
                settingsReadFailed.current = false
                if (readyRef.current) {
                    if (!acceptDefaults(next)) {
                        const reconciled = reconcileForm(getForm(), next)
                        if (reconciled.changed) reconcile(reconciled.form)
                    }
                } else {
                    initializeLatest()
                }
            }).catch((reason: unknown) => {
                if (!ticket.current() || !panelActive.current) return
                const applying = failDefaults()
                if (!explicit || applying) { settingsReadFailed.current = true; setConfigurationError({ key: 'error.readSettings', reason }) }
            })
        }
        const readExplicit = (): void => updateSettings(true)
        readDefaultsSettings.current = readExplicit
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
            if (!lifecycle.current()) return
            if (area === 'local' && changes.settings) updateSettings()
            if (area === 'session' && windowId.current !== undefined) {
                const change = changes[workbenchSessionKey(windowId.current)]
                if (change) {
                    const parsed = workbenchSessionSchema.safeParse(change.newValue === undefined ? { schemaVersion: 2 } : change.newValue)
                    if (parsed.success) { pendingChanges.current += 1; updatePending(parsed.data.pending) }
                }
            }
        }
        chrome.storage.onChanged.addListener(changed)
        updateSettings()
        void (async () => {
            try {
                const browserWindow = await chrome.windows.getCurrent()
                if (!lifecycle.current()) return
                if (browserWindow.id === undefined) { setBootstrapError({ key: 'error.identifyWindow' }); return }
                windowId.current = browserWindow.id
                sessionPendingSequence = pendingChanges.current
                const prepared = await workbench.session(browserWindow.id)
                if (!lifecycle.current()) return
                saved = prepared
                initializeLatest()
            } catch (reason) {
                if (lifecycle.current()) setBootstrapError({ key: 'error.openWorkspace', reason })
            }
        })()
        return () => {
            if (readDefaultsSettings.current === readExplicit) readDefaultsSettings.current = undefined
            chrome.storage.onChanged.removeListener(changed)
        }
    }, [workbench, owner, initialize, reconcile, getForm, updatePending, acceptDefaults, failDefaults, savedAppearance])

    useLayoutEffect(() => {
        if (focusInput.current && view === 'workspace' && !run.busy && !taking) { focusInput.current = false; input.current?.focus() }
    }, [form, run.busy, taking, view])
    useLayoutEffect(() => {
        if (taking || !ready || view !== 'workspace') closePopovers()
        else if (run.busy) changeTaskOptionsOpen(false)
    }, [run.busy, taking, ready, view, changeTaskOptionsOpen, closePopovers])

    const edit = (patch: Partial<WorkbenchForm>): void => { cancelLookup(); if (!takingRef.current) session.edit(patch) }
    const clearInput = (): boolean => {
        cancelLookup()
        if (takingRef.current || !session.clear()) return false
        closePopovers()
        focusInput.current = true
        return true
    }
    const taskEntryCurrent = (): boolean => panelActive.current && !!copyLifecycle && activeCopyLifecycle.current === copyLifecycle
        && copySource.current.workbench === workbench && copySource.current.translation === translation
        && copyLifecycle.workbench === workbench && copyLifecycle.translation === translation
        && owner.current() && readyRef.current && !takingRef.current && isCurrent(copyTaskToken)
    const applySettingsDefaults = (trigger: HTMLButtonElement): void => {
        const config = settingsRef.current
        if (!taskEntryCurrent() || !config || !differsFromSettings(getForm(), config) && !settingsReadFailed.current) return
        if (defaults.request(trigger, () => inlineDefaultsButton.current ?? workspace.current?.querySelector<HTMLButtonElement>('.task-options-trigger'))) cancelLookup()
    }
    const manageProviders = async (trigger: HTMLButtonElement): Promise<void> => {
        if (!taskOptionsVisible.current || !taskEntryCurrent() || viewRef.current !== 'workspace' || run.busy || providerOptionsOperation.current || vocabularyOptionsOperation.current) return
        const lifetime = owner.captureLifecycle(), taskToken = getToken(), source = providerOptionsSource
        const controller = new AbortController()
        const operation: { current(): boolean; abort(): void } = { abort: () => controller.abort(), current: () => providerOptionsOperation.current === operation
            && providerOptionsSourceRef.current === source && lifetime.current() && isCurrent(taskToken)
            && taskOptionsVisible.current && viewRef.current === 'workspace' }
        providerOptionsOperation.current = operation
        const focusAttempt = providerOptionsFocus.capture(trigger)
        setProviderOptionsStatus('opening')
        try {
            let reply: ProviderOptionsResult | undefined
            if (providersNavigation) reply = await providersNavigation.showProviders(() => operation.current(), () => runtime.openOptions(), controller.signal)
            else await runtime.openOptions()
            if (operation.current()) setProviderOptionsStatus(reply === 'busy' ? 'busy' : reply === 'selected' ? undefined : 'failed')
        } catch {
            if (operation.current()) setProviderOptionsStatus('failed')
        } finally {
            if (operation.current()) {
                providerOptionsOperation.current = undefined
                providerOptionsFocus.complete(focusAttempt, () => trigger)
            }
        }
    }
    const openBackup = (): void => {
        const open = () => runtime.openOptions()
        void (providersNavigation ? providersNavigation.showData(() => panelActive.current, open) : open()).catch(() => undefined)
    }
    const hideBackup = (hide: () => void): void => {
        hide()
        // The notice goes away together with the focused button; the section tab above it takes the focus.
        surface.current?.querySelector<HTMLElement>('.workspace-tabs [aria-current="page"]')?.focus()
    }
    const openVocabularySettings = async (trigger: HTMLButtonElement, origin: VocabularySettingsScope): Promise<void> => {
        if (!origin.current() || !readyRef.current || !owner.current() || viewRef.current !== 'vocabulary' || takingRef.current
            || vocabularyOptionsOperation.current || providerOptionsOperation.current) return
        const lifetime = owner.captureLifecycle(), source = providerOptionsSource, taskToken = getToken()
        const controller = new AbortController()
        const operation = { abort: () => controller.abort(), current: (): boolean => vocabularyOptionsOperation.current === operation
            && !controller.signal.aborted && origin.current() && providerOptionsSourceRef.current === source && lifetime.current() && isCurrent(taskToken) && viewRef.current === 'vocabulary' }
        vocabularyOptionsOperation.current = operation
        const retireOrigin = () => { if (vocabularyOptionsOperation.current === operation) retireVocabularyOptions() }
        origin.signal.addEventListener('abort', retireOrigin, { once: true })
        const focusAttempt = providerOptionsFocus.capture(trigger)
        setVocabularyOptionsStatus('opening')
        try {
            let reply: ProviderOptionsResult | undefined
            if (providersNavigation) reply = await providersNavigation.showVocabulary(operation.current, () => runtime.openOptions(), controller.signal)
            else await runtime.openOptions()
            if (operation.current()) setVocabularyOptionsStatus(reply === 'busy' ? 'busy' : reply === 'selected' ? undefined : 'failed')
        } catch { if (operation.current()) setVocabularyOptionsStatus('failed') }
        finally {
            origin.signal.removeEventListener('abort', retireOrigin)
            const current = operation.current()
            if (vocabularyOptionsOperation.current === operation) {
                vocabularyOptionsOperation.current = undefined
                if (current) providerOptionsFocus.complete(focusAttempt, () => trigger)
                else setVocabularyOptionsStatus(undefined)
            }
        }
    }
    const canStart = (): boolean => {
        if (imageTask.current) return false
        if (!taskEntryCurrent() || taking || awaitingHandoffTruth || composing.current) return false
        const current = getForm()
        const selected = settingsRef.current?.providers.find((item) => item.id === current.providerId)
        const status = getState().status
        return !!selected?.models.some((item) => item.id === current.modelId) && status !== 'connecting' && status !== 'streaming'
    }
    const readSelectedOnStart = (current: WorkbenchForm): void => {
        if (!settingsRef.current?.rendering.readLookupAloud || !reader.available || !current.contextualLookup) return
        const term = current.text.slice(current.contextualLookup.start, current.contextualLookup.end)
        sourceSpeechKindRef.current = 'selected'
        setSourceSpeechKind('selected')
        reader.speak('source', term, resolveSpeechLanguage(current.sourceLanguage, term))
    }
    const start = (forceRefresh = false): boolean => {
        cancelLookup()
        if (!canStart()) return false
        const current = getForm()
        if (!current.text.trim()) { setError({ key: 'error.emptyText' }); return false }
        if (countCodePoints(current.text) > MAX_TRANSLATION_TEXT_CODE_POINTS) { setError({ key: 'error.tooLong' }); return false }
        if (isVocabularyGenerationAction(current.actionId ?? '') && !parseVocabularyGenerationTerms(current.text)) { setError({ key: 'error.generationInput' }); return false }
        if (forceRefresh && session.hasUnrunDraft) return false
        if (!session.start(forceRefresh, getForm().targetLanguage === 'auto' ? settingsRef.current?.translation.autoTargets : undefined)) return false
        closePopovers()
        readSelectedOnStart(current)
        return true
    }
    const acceptGeneration = (candidate: PanelGenerationCandidate): boolean => {
        if (generationCandidateRef.current !== candidate) return false
        if (!isCurrentGenerationCandidate(candidate) || !canStart()
            || !settingsRef.current?.actions.some(item => item.id === candidate.selection.actionId)) {
            clearGenerationCandidate()
            return false
        }
        if (!session.generate(candidate.form)) { clearGenerationCandidate(); return false }
        closePopovers()
        generationFocus.current = { token: getToken(), lifecycle: candidate.workbenchLifecycle }
        viewRef.current = 'workspace'
        setView('workspace')
        return true
    }
    const generate = (selection: VocabularyGenerationSelection): boolean => {
        if (generationCandidateRef.current || viewRef.current !== 'vocabulary' || !selection.current() || !canStart() || !copyLifecycle) return false
        const configuration = settingsRef.current
        const original = workbenchForm(getForm())
        const provider = configuration?.providers.find(item => item.id === original.providerId)
        if (!configuration || !provider || !original.modelId || !configuration.actions.some(item => item.id === selection.actionId)) return false
        const next = workbenchForm({ ...original, text: selection.text, actionId: selection.actionId, sourceLanguage: selection.sourceLanguage, targetLanguage: selection.targetLanguage })
        delete next.contextualLookup
        delete next.wordLookup
        delete next.lookupSourceLanguage
        const candidate: PanelGenerationCandidate = {
            selection, form: next, original, input: getState().input, lifecycle: copyLifecycle, vocabulary,
            workbenchLifecycle: owner.captureLifecycle(), taskToken: getToken(), configuration,
            providerName: provider.name, modelId: original.modelId,
        }
        generationCandidateRef.current = candidate
        return acceptGeneration(candidate)
    }
    const switchView = (next: View): void => {
        cancelLookup()
        retireWords.current?.()
        if (next !== viewRef.current) {
            retireVocabularyOptions()
            retireDefaults.current?.()
            closePopovers()
            clearGenerationCandidate()
            stopVocabularyReading()
            retireInline.current?.()
        }
        viewRef.current = next
        setView(next)
    }
    const captureLookupCandidate = (): PanelLookupCandidate | undefined => {
        const element = input.current
        if (!element || !canStart() || !copyLifecycle || element.value !== getForm().text) return
        const range = normalizeContextualLookupRange(element.value, element.selectionStart, element.selectionEnd)
        if (!range) return
        return {
            element, sourceText: element.value, range, lifecycle: copyLifecycle,
            workbenchLifecycle: owner.captureLifecycle(), taskToken: getToken(), input: getState().input,
        }
    }
    const readLookupCandidate = (): void => {
        if (!lookupBoundary.current?.canRead()) return
        const candidate = captureLookupCandidate()
        if (!candidate) { clearLookupCandidate(); return }
        lookupCandidateRef.current = candidate
        setLookupCandidate(candidate)
    }
    const lookup = (trigger: 'manual' | 'automatic' | 'translate' = 'manual', captured?: PanelLookupCandidate): boolean => {
        cancelLookup()
        const candidate = captured ?? lookupCandidateRef.current
        const element = input.current
        if (!canStart() || !candidate || !element || !isCurrentLookupCandidate(candidate)) return false
        const range = normalizeContextualLookupRange(element.value, element.selectionStart, element.selectionEnd)
        if (element.value !== candidate.sourceText || !range || !sameContextualLookup(range, candidate.range)) { clearLookupCandidate(); return false }
        if (trigger === 'automatic' && sameContextualLookup(getForm().contextualLookup, range)) return false
        if (trigger === 'translate') {
            if (!session.translatePart(range)) return false
            resultHeading.current?.focus()
            return true
        }
        if (!session.lookup(range)) return false
        readSelectedOnStart(getForm())
        lookupGroup.current?.focus()
        return true
    }
    const captureAutomaticLookup = (field: HTMLTextAreaElement): LookupTicket | undefined => {
        const candidate = captureLookupCandidate(), configuration = settingsRef.current
        if (!candidate?.element || field !== candidate.element || sameContextualLookup(getForm().contextualLookup, candidate.range)) return
        const current = (): boolean => settingsRef.current?.rendering.lookupAutomatically === true && canStart() && viewRef.current === 'workspace' && configuration === settingsRef.current
                && isCurrentLookupCandidate(candidate) && field.value === candidate.sourceText
                && sameContextualLookup(candidate.range, normalizeContextualLookupRange(field.value, field.selectionStart, field.selectionEnd))
        return { key: `${candidate.range.start}:${candidate.range.end}`, current,
            submit: () => current() && lookup('automatic', candidate),
        }
    }
    const exitLookup = (): void => {
        if (!taskEntryCurrent() || !session.exitLookup()) return
        focusInput.current = true
    }
    const copy = async (): Promise<void> => {
        cancelLookup()
        if (!copyLifecycle || activeCopyLifecycle.current !== copyLifecycle
            || copyLifecycle.workbench !== workbench || copyLifecycle.translation !== translation
            || copySource.current.workbench !== workbench || copySource.current.translation !== translation
            || !owner.current() || !readyRef.current || takingRef.current || !isCurrent(copyTaskToken)) return
        const taskToken = getToken()
        if (!isCurrent(taskToken)) return
        const current = getState()
        if (!current.text) return
        const operation: PanelCopyOperation = {
            lifecycle: copyLifecycle, workbenchLifecycle: owner.captureLifecycle(), taskToken,
            input: current.input, text: current.text,
        }
        dismissWords.current?.()
        copyOperation.current = operation
        setCopyFeedback(undefined)
        try {
            await navigator.clipboard.writeText(operation.text)
            if (isCurrentCopy(operation)) setCopyFeedback({ operation, kind: 'copied' })
        } catch {
            if (isCurrentCopy(operation)) setCopyFeedback({ operation, kind: 'unavailable' })
        }
    }
    const canRestore = (): boolean => {
        const status = getState().status
        return taskEntryCurrent() && !taking && !awaitingHandoffTruth && !composing.current && status !== 'connecting' && status !== 'streaming'
    }
    const imageTitle = t.t('image.recognize')
    const regionTitle = t.t('region.select')
    // Area recognition on the active page; the recognized text returns as a handoff.
    const [region, setRegion] = useState<{ busy: boolean; failed?: { reason: unknown } }>({ busy: false })
    const selectRegion = (): void => {
        const id = windowId.current
        if (id === undefined || region.busy) return
        setRegion({ busy: true })
        runtime.startRegionCapture(id).then(() => setRegion({ busy: false }), (reason: unknown) => setRegion({ busy: false, failed: { reason } }))
    }
    const beginImage = () => {
        if (imageTask.current || viewRef.current !== 'workspace' || !canRestore()) return
        cancelLookup(); clearLookupCandidate(); closePopovers(); retireDefaults.current?.()
        retireWords.current?.(); retireInline.current?.()
        const lifetime = owner.captureLifecycle()
        imageTask.current = () => lifetime.current() && taskEntryCurrent() && viewRef.current === 'workspace'
        setImageOpen(true)
    }
    const ticket = imageTask.current
    useLayoutEffect(() => {
        if (imageOpen && (!ticket?.() || taking || awaitingHandoffTruth || run.busy || isComposing)) dismissImage()
    })
    const acceptImage = (value: string) => {
        const text = value.replace(/\r\n?/g, '\n')
        if (!ticket || imageTask.current !== ticket || !ticket() || !canRestore()
            || !text.trim() || countCodePoints(text) > MAX_TRANSLATION_TEXT_CODE_POINTS) return
        const { sourceLanguage, targetLanguage, autoTargets, providerId, modelId } = getForm()
        const selected = settingsRef.current?.providers.find(p => p.id === providerId)
        dismissImage()
        open({
            form: workbenchForm({ text, sourceLanguage, targetLanguage, actionId: 'translate',
                ...(autoTargets ? { autoTargets } : {}),
                ...(selected && modelId && selected.models.some(m => m.id === modelId) ? { providerId: selected.id, modelId } : {}),
            }),
            result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' },
        })
        focusInput.current = true
    }
    /** The disclosure scope and current task still gate a single synchronous open. */
    const openSnapshot = (origin: 'history' | 'vocabulary', entry: WorkbenchEntry, scope: RecordOpenScope): void => {
        if (viewRef.current !== origin || !scope.current() || !canRestore()) return
        const original = getForm(), originalInput = getState().input, token = getToken(), lifetime = owner.captureLifecycle()
        const config = settingsRef.current, reconciled = config ? reconcileForm(entry.form, config) : { form: entry.form, changed: false }
        if (!scope.current() || !lifetime.current() || !isCurrent(token) || viewRef.current !== origin
            || !sameTask(original, getForm()) || originalInput !== getState().input || !canRestore()) return
        cancelLookup(); closePopovers()
        open({ ...entry, form: reconciled.form })
        focusInput.current = true
        viewRef.current = 'workspace'; setView('workspace')
    }
    const openHistoryItem = (item: HistoryItemV1, scope: RecordOpenScope): void => openSnapshot('history', fromHistoryItem(item), scope)
    const openVocabularyItem = (item: VocabularyItemV1, scope: RecordOpenScope): void => openSnapshot('vocabulary', fromWorkbenchSnapshot({
        text: item.term, sourceLanguage: item.sourceLanguage, targetLanguage: item.targetLanguage,
        ...(settingsRef.current?.defaultProviderId ? { providerId: settingsRef.current.defaultProviderId } : {}),
        actionId: 'translate', result: item.description, outputRenderingFormat: 'inherit', status: 'completed',
        language: { targetLanguage: item.targetLanguage, ...(item.sourceLanguage === 'auto' ? { sourceKind: 'unknown' } : { sourceLanguage: item.sourceLanguage, sourceKind: 'explicit' }) },
    }), scope)
    const listenToWord = (item: VocabularyItemV1): void => {
        if (!taskEntryCurrent() || viewRef.current !== 'vocabulary') return
        const now = reader.getState()
        if (now.status === 'speaking' && now.operation === wordOperationRef.current && speakingWordRef.current === item.id) { stopVocabularyReading(item.id); return }
        speakingWordRef.current = item.id
        sourceSpeechKindRef.current = 'original'
        setSpeakingWordId(item.id)
        setSourceSpeechKind('original')
        const operation = reader.speak('source', item.term, resolveSpeechLanguage(item.sourceLanguage, item.term))
        wordOperationRef.current = operation
        setWordOperation(operation)
    }
    const listen = (target: 'source' | 'result'): void => {
        if (!taskEntryCurrent()) return
        dismissWords.current?.()
        const now = reader.getState()
        if (now.status === 'speaking' && now.target === target && (target === 'result' || sourceSpeechKindRef.current === 'original' && now.operation !== wordOperationRef.current)) { reader.stop(now.operation); return }
        const current = getState()
        if (target === 'result' && (current.status === 'connecting' || current.status === 'streaming')) return
        speakingWordRef.current = ''
        wordOperationRef.current = undefined
        sourceSpeechKindRef.current = 'original'
        setSpeakingWordId('')
        setWordOperation(undefined)
        setSourceSpeechKind('original')
        const draft = getForm()
        if (target === 'source') reader.speak('source', draft.text, sourceSpeechLanguage(draft.sourceLanguage, current.input?.text === draft.text ? current.language : undefined, draft.text))
        else reader.speak('result', resultSpeechText(current), current.language?.targetLanguage ?? current.input?.targetLanguage)
    }
    const listenSelected = (): void => {
        if (!taskEntryCurrent()) return
        const current = getForm()
        if (!current.contextualLookup) return
        const now = reader.getState()
        if (now.status === 'speaking' && now.target === 'source' && sourceSpeechKindRef.current === 'selected') { reader.stop(now.operation); return }
        const term = current.text.slice(current.contextualLookup.start, current.contextualLookup.end)
        setSpeakingWordId('')
        speakingWordRef.current = ''
        wordOperationRef.current = undefined
        setWordOperation(undefined)
        sourceSpeechKindRef.current = 'selected'
        setSourceSpeechKind('selected')
        reader.speak('source', term, resolveSpeechLanguage(current.sourceLanguage, term))
    }
    const navigateTask = (direction: -1 | 1): boolean => {
        cancelLookup()
        if (takingRef.current || !navigate(direction)) return false
        closePopovers()
        const config = settingsRef.current
        if (config) {
            const reconciled = reconcileForm(getForm(), config)
            if (reconciled.changed) { reconcile(reconciled.form); return true }
        }
        return true
    }
    const sideNavigation = useRef(navigateTask)
    sideNavigation.current = navigateTask
    useLayoutEffect(() => {
        const surface = workspace.current, additionalSurface = navigationArea.current
        if (!surface || !additionalSurface || !ready || view !== 'workspace') return
        return installSideButtonNavigation({ surface, additionalSurface,
            enabled: () => readyRef.current && viewRef.current === 'workspace' && copySource.current.workbench === workbench && copySource.current.translation === translation,
            navigate: direction => sideNavigation.current(direction),
            focus: () => { additionalSurface.focus() },
        })
    }, [ready, view, workbench, translation])
    const wordInput = run.state.input
    const wordProvider = run.state.resolution?.providerId ?? wordInput?.providerId
    const wordModel = run.state.resolution?.modelId ?? wordInput?.modelId
    const wordOwner = useMemo(() => ({}), [wordInput, run.state.text, workbench, translation, vocabulary, speech, copyLifecycle, session.taskVersion, settings?.revision])
    const validWordModel = settings?.providers.some(provider => provider.id === wordProvider && provider.models.some(model => model.id === wordModel))
    const words = useWordHover(ready && view === 'workspace' && !taking && !isComposing && settings?.rendering.wordHover && run.state.status === 'completed' && !!run.state.text && wordInput && wordProvider && wordModel && validWordModel ? {
        owner: wordOwner, revision: settings.revision, providerId: wordProvider, modelId: wordModel, targetLanguage: form.targetLanguage, locale,
        autoTargets: form.autoTargets, lookupSourceLanguage: run.state.language?.targetLanguage,
        presentation: [settings.rendering.markdown, run.state.outputRenderingFormat].join(':'),
        current: () => inlineOwner.current() && settingsRef.current?.revision === settings.revision && settingsRef.current.rendering.wordHover
            && getState().status === 'completed' && getState().input === wordInput && getState().text === run.state.text,
        lookupId: (term, sourceLanguage) => vocabulary.lookup(term, sourceLanguage).then(item => item?.id),
        collect: entry => vocabulary.collect(entry).then(({ item }) => item.id),
        forget: id => vocabulary.forget(id),
        subscribe: vocabulary.subscribe,
        reader: { available: reader.available, getState: reader.getState, stop: reader.stop, speak: reader.speak },
        openDetails: candidate => {
            if (!inlineOwner.current() || settingsRef.current !== settings) return false
            const accepted = session.wordDetails(candidate, wordInput)
            if (accepted) { composing.current = false; input.current?.focus() }
            return accepted
        },
    } : undefined, wordRoot)
    retireWords.current = words.retire
    dismissWords.current = words.dismiss
    const resultOwner = useMemo(() => ({}), [wordOwner, settings?.rendering.markdown, run.state.outputRenderingFormat, view])
    const resultCurrent = (): boolean => inlineOwner.current() && viewRef.current === 'workspace'
        && settingsRef.current === settings && getState().status === 'completed' && getState().input === wordInput && getState().text === run.state.text
    const captureResult = (text: string): LookupTicket | undefined => {
        if (!resultCurrent() || !settings) return
        const proof = getState()
        return { key: text, current: resultCurrent, submit: () => {
            if (!resultCurrent() || !session.resultSelection(resultSelectionInput(text, proof, { ...getForm(), autoTargets: settings.translation.autoTargets }), proof.input, proof.text)) return false
            resultHeading.current?.focus(); return true
        } }
    }
    const provider = settings?.providers.find((item) => item.id === form.providerId)
    const automaticUi = useContextualLookupUi(ready && view === 'workspace' && input.current ? {
        mode: 'panel', owner: lookupUiOwner, locale: t.locale, field: input.current,
        current: () => taskEntryCurrent() && viewRef.current === 'workspace', canQuery: canStart,
        onControl: cancel => { cancelLookupUi.current = cancel },
        automatic: { get: () => settingsRef.current?.rendering.lookupAutomatically === true, capture: captureAutomaticLookup },
    } : undefined, autoLookupSlot)
    const action = settings?.actions.find((item) => item.id === form.actionId)
    const count = countCodePoints(form.text)
    const limit = MAX_TRANSLATION_TEXT_CODE_POINTS.toLocaleString(locale)
    const speakingSource = reader.speaking && reader.state.target === 'source' && !speakingWordId && sourceSpeechKind === 'original'
    const speakingSelected = reader.speaking && reader.state.target === 'source' && sourceSpeechKind === 'selected'
    const speakingResult = reader.speaking && reader.state.target === 'result'
    const speakingWord = reader.speaking && reader.state.operation === wordOperation && speakingWordId ? speakingWordId : ''
    const errorText = error ? (error.reason === undefined ? t.t(error.key, { limit }) : failureText(error.reason, common, t.t(error.key))) : ''
    const configurationErrorText = configurationError ? (configurationError.reason === undefined ? t.t(configurationError.key, { limit }) : failureText(configurationError.reason, common, t.t(configurationError.key))) : ''
    const bootstrapErrorText = bootstrapError ? (bootstrapError.reason === undefined ? t.t(bootstrapError.key, { limit }) : failureText(bootstrapError.reason, common, t.t(bootstrapError.key))) : ''
    const described = run.state.error ? describeError(run.state.error, common) : undefined
    const reasoning = run.state.resolution?.effectivePreferences.reasoning
    const reasoningValue = reasoning?.mode === 'effort' ? reasoning.value : reasoning?.mode === 'budget' ? t.t('applied.tokens', { count: reasoning.tokens }) : reasoning?.mode === 'provider-default' ? t.t('applied.providerDefault') : reasoning?.mode ?? ''
    const actionName = action ? displayActionName(action, t.locale) : t.t('run.translate')
    const taskSummary = `${actionName} · ${form.modelId ?? t.t('field.noModel')}`
    const defaultsDisabled = !defaultsEligible() || defaults.busy
    const defaultsNotice = defaults.busy ? t.t('task.defaults.reading') : defaults.feedback === 'unavailable' ? t.t('task.defaults.unavailable')
        : defaults.feedback === 'current' ? t.t('task.defaults.current') : defaultsDifferent ? t.t('task.defaults.different') : ''
    const defaultsDescription = [defaultsNotice ? defaultsStatusId : '', configurationErrorText ? settingsErrorId : ''].filter(Boolean).join(' ') || undefined
    const canRunCurrent = !!provider && !!form.text.trim() && count <= MAX_TRANSLATION_TEXT_CODE_POINTS && !taking && !awaitingHandoffTruth && !isComposing
    const retryAvailable = (run.state.status === 'failed' || run.state.status === 'cancelled') && run.state.error?.code !== 'CONTENT_BLOCKED'
    const saveWord = collect.collectable && collect.state.status !== 'unavailable' ? (
        <SaveButton saved={collect.state.status === 'saved'} className="quiet small" disabled={taking || collect.state.status === 'unknown' || collect.state.status === 'busy'} title={collect.state.status === 'saved' ? common.t('action.removeWordTitle') : common.t('action.saveWordTitle')} onClick={() => void collect.toggle()}>{collect.state.status === 'saved' ? common.t('action.saved') : collect.state.status === 'busy' ? common.t('action.saving') : common.t('action.saveWord')}</SaveButton>
    ) : null
    const resultOptions = run.state.resolution || run.state.historyId ? <>
        {run.state.historyId ? <p className="hint">{t.t('result.savedToHistory')}</p> : null}
        {run.state.resolution ? <div className="effective-preferences"><strong>{t.t('applied.summary')}</strong><p>{run.state.resolution.modelId}</p><p>{t.t('applied.reasoning', { value: reasoningValue })}</p><p>{t.t('applied.temperature', { value: run.state.resolution.effectivePreferences.temperature ?? t.t('applied.providerDefault') })}</p><p>{t.t('applied.outputLimit', { value: run.state.resolution.effectivePreferences.maxOutputTokens ?? t.t('applied.providerDefault') })}</p></div> : null}
    </> : null
    return (
        <LocaleProvider locale={locale}>
        <main ref={surface} className="workbench ui-controls" data-status={run.state.status} data-view={view} onKeyDown={(event) => {
                if (viewRef.current !== 'workspace' || takingRef.current || event.defaultPrevented) return
                const path = event.nativeEvent.composedPath()
                if (!path.some(node => node === workspace.current || node === navigationArea.current)) return
                const direction = navigationShortcut(event.nativeEvent)
                if (direction === undefined || !session.canBack && !session.canForward) return
                // On macOS an unhandled Cmd+[ or Cmd+] moves the page in the tab, so the panel keeps the key at both ends.
                event.preventDefault()
                if (navigateTask(direction)) navigationArea.current?.focus()
            }}>
            <header className="workspace-header">
                <h1 className="sr-only">{t.t('header.title')}</h1>
                <WorkbenchNavigation area={navigationArea} canBack={session.canBack} canForward={session.canForward} disabled={view !== 'workspace' || taking || awaitingHandoffTruth || !ready} onNavigate={navigateTask} />
                <nav className="tabs workspace-tabs" aria-label={t.t('nav.label')}>
                    <button type="button" aria-label={t.t('nav.workspaceLabel')} aria-current={view === 'workspace' ? 'page' : undefined} onClick={() => switchView('workspace')}>{t.t('nav.workspace')}</button>
                    <button type="button" aria-current={view === 'history' ? 'page' : undefined} onClick={() => switchView('history')}>{t.t('nav.history')}</button>
                    <button type="button" aria-current={view === 'vocabulary' ? 'page' : undefined} onClick={() => switchView('vocabulary')}>{t.t('nav.vocabulary')}</button>
                </nav>
                <button type="button" className="quiet icon-button settings-button" aria-label={t.t('header.settings')} title={t.t('header.settings')} onClick={() => void runtime.openOptions()}><GearIcon /></button>
            </header>
            <div className="workbench-main">
            {ready && backup.reminder ? <BackupReminderNotice reminder={backup.reminder} onOpen={openBackup} onSnooze={() => hideBackup(backup.snooze)} onStop={() => hideBackup(backup.stop)} /> : null}
            {handoff.failure ? <div className="notice handoff" role="alert"><p>{failureText(handoff.failure.reason, common, t.t('error.receiveTask'))}</p>
                <button type="button" className="small" disabled={handoff.taking || !ready} onClick={handoff.retry}>{t.t('handoff.retry')}</button></div> : null}
            {!ready ? <div className="empty-inline">
                {configurationErrorText ? <p role="alert">{configurationErrorText}</p> : null}
                {bootstrapErrorText ? <p role="alert">{bootstrapErrorText}</p> : null}
                {configurationErrorText || bootstrapErrorText ? <p>{t.t('empty.checkConfiguration')}</p> : <p>{t.t('empty.opening')}</p>}
            </div> : view !== 'workspace' ? <>
                {view === 'history'
                    ? <HistoryPanel client={history} enabled={settings?.history.enabled ?? true} markdown={settings?.rendering.markdown ?? true} canOpen={!run.busy && !taking && !awaitingHandoffTruth && !isComposing}
                        onOpen={openHistoryItem} onOpenSettings={() => void runtime.openOptions()}
                        />
                    : <VocabularyPanel client={vocabulary} markdown={settings?.rendering.markdown ?? true} canOpen={!run.busy && !taking && !awaitingHandoffTruth && !isComposing}
                        onOpen={openVocabularyItem} onStopListening={stopVocabularyReading} {...(reader.available ? { onListen: listenToWord, speakingId: speakingWord } : {})}
                        onOpenSettings={() => void runtime.openOptions()}
                        onOpenVocabularySettings={(trigger, scope) => void openVocabularySettings(trigger, scope)} settingsStatus={vocabularyOptionsStatus}
                        generation={{
                            actions: settings?.actions ?? [], providerName: provider?.name, modelId: form.modelId,
                            disabled: !provider || !form.modelId || run.busy || taking || awaitingHandoffTruth || isComposing,
                            getDefaults: getForm, onGenerate: generate,
                            onInvalidate: clearGenerationCandidate, onOpenWorkspace: () => switchView('workspace'),
                         }} />}
            </> : <section ref={workspace} className="workspace-content">
                <div ref={workspaceOverlay} className="workspace-overlay" />
                 <div ref={workspaceBody} className="workspace-body">
                 <div className="workspace-source">
                <fieldset className="borderless language-direction" disabled={run.busy || taking || awaitingHandoffTruth}>
                    <label className="field"><span className="sr-only">{t.t('field.from')}</span><PageSelect label={t.t('field.from')} value={form.sourceLanguage}
                        disabled={run.busy || taking || awaitingHandoffTruth} scope={[workbench, translation, session.taskVersion]}
                        onChange={(selectedValue) => edit({ sourceLanguage: selectedValue })}
                        options={[
                            { value: 'auto', label: languageName('auto', locale) },
                            ...languages.map(([id, name]) => ({ value: id, label: name })),
                        ]} /></label>
                    <ForwardIcon />
                    <label className="field"><span className="sr-only">{t.t('field.to')}</span><PageSelect label={t.t('field.to')} value={form.targetLanguage}
                        disabled={run.busy || taking || awaitingHandoffTruth} scope={[workbench, translation, session.taskVersion]}
                        onChange={(targetLanguage) => edit({ targetLanguage, ...(targetLanguage === 'auto' && settingsRef.current ? { autoTargets: { ...settingsRef.current.translation.autoTargets } } : {}) })}
                        options={[{ value: 'auto', label: `${common.t('language.autoTarget')} (${languageName(form.autoTargets?.first ?? settings?.translation.autoTargets.first ?? 'zh-Hans', locale)} ⇄ ${languageName(form.autoTargets?.second ?? settings?.translation.autoTargets.second ?? 'en', locale)})` }, ...languages.map(([id, name]) => ({ value: id, label: name }))]} /></label>
                </fieldset>
                 {!settings?.providers.length ? <p className="hint configuration-notice">{t.t('empty.addProvider')} <button type="button" className="small" onClick={() => void runtime.openOptions()}>{common.t('action.openSettings')}</button></p> : null}
                {form.wordLookup === 'details' && !provider?.models.some(model => model.id === form.modelId) ? <p className="notice" role="status">{t.t('lookup.selectProvider')}</p> : null}
                {region.failed ? <p className="hint region-capture-error" role="alert">{failureText(region.failed.reason, common, common.t('error.reason.capture-failed'))}</p> : null}
                <div className="source-composer">
                <div className="field source-field"><div className="source-heading"><label htmlFor="workbench-input">{t.t('field.text')}</label><span className="row">
                    <button type="button" className="quiet icon-button" ref={imageButton} aria-label={imageTitle} title={imageTitle}
                        disabled={!ready || run.busy || taking || awaitingHandoffTruth || isComposing} onClick={beginImage}>
                        <ImageIcon />
                    </button>
                    <button type="button" className="quiet icon-button" aria-label={regionTitle} title={regionTitle} aria-busy={region.busy}
                        disabled={!ready || region.busy || run.busy || taking || awaitingHandoffTruth || isComposing} onClick={selectRegion}>
                        <ScanTextIcon />
                    </button>
                    {reader.available ? <SpeakButton speaking={speakingSource} className="quiet icon-button" disabled={!form.text.trim() || taking} aria-label={speakingSource ? common.t('action.stopReading') : common.t('action.listenToOriginal')} title={speakingSource ? common.t('action.stopReading') : common.t('action.listenToOriginal')} onClick={() => listen('source')} /> : null}
                    <button type="button" className="quiet icon-button" disabled={taking || (!form.text && !run.state.text)} aria-label={t.t('field.clear')} title={t.t('field.clearHint')} onClick={() => clearInput()}><CloseIcon /></button>
                </span></div><textarea id="workbench-input" ref={input} rows={4} disabled={run.busy || taking || awaitingHandoffTruth} value={form.text} placeholder={t.t('field.placeholder')} onChange={(event) => edit({ text: event.target.value })} onSelect={readLookupCandidate} onPointerUp={readLookupCandidate} onKeyUp={(event) => { if (!event.nativeEvent.isComposing) readLookupCandidate() }} onCompositionStart={() => { composing.current = true; retireDefaults.current?.(); setIsComposing(true); clearLookupCandidate() }} onCompositionEnd={() => { composing.current = false; setIsComposing(false) }} onKeyDown={(event) => {
                    if (event.defaultPrevented || composing.current || event.nativeEvent.isComposing) return
                    if (event.key === 'Escape' && currentCandidate) { event.preventDefault(); cancelOriginalSelection() }
                    else if (event.key === 'Escape') { if (clearInput()) event.preventDefault() }
                    else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); if (start()) resultHeading.current?.focus() }
                }} /></div>
                {isVocabularyGenerationAction(form.actionId ?? '') ? <p className="hint source-generation-hint">{t.t('generation.inputHint')}</p> : null}
                 <ContextualLookupControls count={<span className={count > MAX_TRANSLATION_TEXT_CODE_POINTS ? 'over-limit' : 'hint source-count'}>{t.t('run.count', { count: count.toLocaleString(locale), limit })}</span>} automatic={<>
                    {automaticUi.retrying || automaticUi.phase > 1 ? <button type="button" className="small" aria-busy={automaticUi.retrying} disabled={automaticUi.retrying} onClick={automaticUi.retry}>{t.t(automaticUi.retrying ? 'lookup.controls.loading' : 'lookup.controls.failed')}</button> : null}
                     <div ref={autoLookupSlot} />
                 </>} groupRef={lookupGroup} submitRef={lookupSubmit} cancelRef={lookupCancel} onCancel={cancelOriginalSelection} candidateRef={lookupCandidateSlot} candidateTerm={currentCandidate ? currentCandidate.sourceText.slice(currentCandidate.range.start, currentCandidate.range.end) : undefined} currentTerm={form.contextualLookup ? form.text.slice(form.contextualLookup.start, form.contextualLookup.end) : undefined} disabled={!provider || !ready || run.busy || taking || isComposing} taking={taking} canBack={session.canBack} speechAvailable={reader.available} speakingSelected={speakingSelected} onLookup={() => { lookup() }} translateRef={lookupTranslate} onTranslate={() => { lookup('translate') }} onExit={exitLookup} onBack={() => { if (navigateTask(-1)) document.querySelector<HTMLElement>('.workbench-navigation')?.focus() }} onListen={listenSelected} />
                <div className="run-bar">
                    <TaskOptionsDisclosure open={taskOptionsOpen} onOpenChange={changeTaskOptionsOpen} summary={taskSummary} disabled={run.busy || taking || awaitingHandoffTruth}
                        overlay={workspaceOverlay} boundary={workspaceBody} fallbackFocus={navigationArea} footer={<div className="task-options-manage">
                            <button type="button" className="accent small" disabled={providerOptionsStatus === 'opening'} aria-busy={providerOptionsStatus === 'opening'} onClick={event => void manageProviders(event.currentTarget)}>{t.t('task.manageProviders')} <ChevronRightIcon /></button>
                            {providerOptionsStatus && providerOptionsStatus !== 'opening' ? <p className="hint" role="status">{t.t(`task.providers.${providerOptionsStatus}`)}</p> : null}
                        </div>}>
                        <label className="field">{t.t('field.action')}<PageSelect label={t.t('field.action')} value={form.actionId ?? 'translate'}
                            disabled={!taskOptionsOpen || run.busy || taking} scope={[workbench, translation, session.taskVersion]}
                            onChange={(selectedValue) => edit({ actionId: selectedValue })}
                            options={settings?.actions.map(item => ({ value: item.id, label: displayActionName(item, t.locale) })) ?? []} /></label>
                        <label className="field">{t.t('field.provider')}<PageSelect label={t.t('field.provider')} value={form.providerId ?? ''}
                            disabled={!taskOptionsOpen || run.busy || taking || !settings?.providers.length} scope={[workbench, translation, session.taskVersion]}
                            onChange={(selectedValue) => {
                                const selected = settings?.providers.find(item => item.id === selectedValue)
                                if (selected) edit({ providerId: selected.id, modelId: selected.defaultModelId })
                            }}
                            options={[
                                ...(!settings?.providers.length ? [{ value: '', label: t.t('field.noProvider') }] : []),
                                ...(settings?.providers.map(item => ({ value: item.id, label: item.name })) ?? []),
                            ]} /></label>
                        <label className="field">{t.t('field.model')}<PageSelect label={t.t('field.model')} value={form.modelId ?? ''} placeholder={t.t('field.noModel')}
                            disabled={!taskOptionsOpen || run.busy || taking || !provider} scope={[workbench, translation, session.taskVersion, form.providerId]}
                            onChange={(value) => edit({ modelId: value })}
                            options={provider?.models.map(item => ({ value: item.id, label: item.id })) ?? []} /></label>
                    </TaskOptionsDisclosure>
                     <button type="button" className="primary" aria-keyshortcuts="Control+Enter Meta+Enter" title={t.t('run.shortcut')} disabled={run.busy || !canRunCurrent} onClick={() => { if (start()) resultHeading.current?.focus() }}>{form.contextualLookup ? t.t('lookup.action') : (form.actionId ?? 'translate') === 'translate' ? t.t('run.translate') : t.t('run.runAction')}</button>
                </div>
                </div>
                {defaultsNotice || configurationErrorText ? <div className="task-defaults-line">
                    {defaultsNotice ? <p className="hint" id={defaultsStatusId} role="status">{defaultsNotice}</p> : null}
                    {defaultsDifferent || defaults.busy || configurationErrorText ? <button type="button" className="soft small" ref={inlineDefaultsButton}
                        disabled={defaultsDisabled} aria-busy={defaults.busy} aria-describedby={defaultsDescription} onClick={event => applySettingsDefaults(event.currentTarget)}>{configurationErrorText ? t.t('task.defaults.retry') : t.t('task.defaults.shortApply')}</button> : null}
                </div> : null}
                 {configurationErrorText || errorText ? <p className="hint workspace-source-error" id={settingsErrorId} role="alert">{configurationErrorText || errorText}</p> : null}
                 </div>
                 <WorkbenchResult resultRoot={wordRoot} wordHover={words.enabled} controls={inlineSpeech.controls} result={run.state} markdown={settings?.rendering.markdown ?? true}
                    heading={<><h2 ref={resultHeading} tabIndex={-1}>{t.t('result.title')}</h2>{run.state.resolution?.dictionary || run.state.input?.wordLookup === 'details' ? <span className="badge">{common.t('badge.dictionary')}</span> : null}</>}
                    meta={<ResultLanguage language={run.state.language} />}>
                    {session.hasUnrunDraft ? <p className="hint" role="status">{t.t('result.previousDraft')}</p> : null}
                    {!session.hasUnrunDraft && run.state.status === 'completed' && run.state.truncated === undefined && !run.state.resolution ? <p className="hint">{t.t('result.restored')}</p> : null}
                    {run.state.truncated ? <div className="notice truncated-hint" role="status"><p>{t.t('result.truncated')}</p><button type="button" className="small" onClick={() => void runtime.openOptions()}>{common.t('action.openSettings')}</button></div> : null}
                    {run.state.status === 'cancelled' ? <p className="hint">{t.t('result.stoppedHint')}</p> : null}
                    {run.state.status === 'failed' && !run.state.error ? <p className="hint">{t.t('result.failedHint')}</p> : null}
                    {run.state.error && described ? <div className="alert" role="alert" data-code={run.state.error.code}><strong>{described.title}</strong><p>{described.text}</p>{run.state.error.code === 'CONFIG_INVALID' || run.state.error.code === 'AUTH_INVALID' || run.state.error.code === 'CONTENT_BLOCKED' ? <button type="button" className="small" onClick={() => void runtime.openOptions()}>{common.t('action.openSettings')}</button> : null}</div> : null}
                     {retryAvailable ? <button type="button" className="soft" disabled={!canRunCurrent} onClick={() => { if (start(!session.hasUnrunDraft)) resultHeading.current?.focus() }}>{common.t('action.retry')}</button> : null}
                    {run.state.resolution?.warnings.length ? <div className="notice" role="status">{run.state.resolution.warnings.map((warning) => <p key={warning.field + warning.code}>{warningText(warning, common)}</p>)}</div> : null}
                    {reader.state.status === 'failed' && !reader.state.target?.startsWith('word:') && (!reader.state.target?.startsWith('inline:') || inlineSpeech.failureReason) ? <div className="notice" role="status">{common.t(`speech.${reader.state.reason ?? 'unknown'}`)}</div> : null}
                    {collect.state.error !== undefined ? <div className="alert" role="alert">{failureText(collect.state.error, common, common.t('collect.failed'))}</div> : null}
                </WorkbenchResult>
                <ResultSelectionControls options={ready && view === 'workspace' && run.state.status === 'completed' && wordRoot.current ? {
                    mode: 'result', owner: resultOwner, locale: t.locale, current: resultCurrent, canQuery: resultCurrent,
                    onControl: (_cancel, handle) => { resultUi.current = handle },
                    view: { body: wordRoot.current, capture: captureResult, onSelectionStart: () => { clearLookupCandidate(); dismissWords.current?.() } },
                } : undefined} />
                </div>
                <ResultToolbar result={run.state} markdown={settings?.rendering.markdown ?? true} copyStatus={copyStatus} taking={taking} busy={run.busy}
                    speechAvailable={reader.available} speaking={speakingResult} onCopy={() => void copy()} onListen={() => listen('result')} collect={saveWord} options={resultOptions}
                     onStop={() => { cancel(); resultHeading.current?.focus() }} onTranslateAgain={() => { if (start(true)) resultHeading.current?.focus() }} canTranslateAgain={run.state.status === 'completed' && !session.hasUnrunDraft && canRunCurrent}
                    feedback={copyStatus === 'unavailable' ? <div className="notice copy-feedback" role="status">{t.t('notice.copyUnavailable')}</div> : null}
                    open={activePopover === 'result'} onOpenChange={changeResultOptionsOpen} overlay={workspaceOverlay} boundary={workspaceBody} fallbackFocus={navigationArea} />
            </section>}
            </div>
            {imageOpen && <ImageDialog ocr={settings?.ocr ?? { language: 'zh-Hans+en' }} openOptions={() => void runtime.openOptions()} accept={acceptImage} cancel={() => {
                if (ticket && imageTask.current === ticket && ticket()) {
                    dismissImage()
                    imageButton.current?.focus()
                }
            }} />}
        </main>
        </LocaleProvider>
    )
}
