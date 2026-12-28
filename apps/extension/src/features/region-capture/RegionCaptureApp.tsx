import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, type PublicError, type SettingsProjectionV1, type TranslationStartMessageV1, type WorkbenchSnapshot } from '@limid/contracts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { errorText, isPublicErrorCarrier } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { regionCaptureMessages } from '../../i18n/messages/region-capture'
import { useMessages } from '../../i18n/react'
import type { RecognitionConnect } from '../../platform/chrome/runtime/recognition-port-client'
import type { RuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationPortClient } from '../../platform/chrome/runtime/translation-port-client'
import { CardError, CardRecovery } from '../translation/CardFailure'
import { pageTarget, requestPageModel, SITE_MODEL_GONE, type PageModel } from '../translation/page-model'
import { useTranslation } from '../translation/use-translation'
import type { Region, Size } from '../ocr/image'
import { localEngine } from '../ocr/local-engine'
import { modelEngine, RECOGNITION_MODEL_GONE } from '../ocr/model-engine'
import { recognize } from '../ocr/recognize'
import type { RegionCaptureClient, RegionSession } from './client'
import { placeCard, toViewportBox } from './geometry'
import { RegionSelection } from './RegionSelection'
import { ResultCard, type ResultView } from './ResultCard'

export type RegionCaptureMode = 'card' | 'workbench'
/** `adjusted`: the box changed and the model waits for the user. `refused`: `notice` says why there is no text. */
type Recognition = 'idle' | 'running' | 'done' | 'adjusted' | 'empty' | 'failed' | 'timeout' | 'refused'
/** `run` shows the translation client's state; the others exist before a request was sent. */
type Phase = 'none' | 'preparing' | 'stopped' | 'run'

export interface RegionCaptureAppProps {
    mode: RegionCaptureMode
    image: ImageBitmap
    /** The right-clicked image as a box; recognized at once. */
    preset?: Region | undefined
    /** How to recognize: always the way chosen in the settings. */
    ocr: RegionSession['ocr']
    client: RegionCaptureClient
    runtime: Pick<RuntimeRequestClient, 'getSettingsProjection' | 'openOptions'>
    translation: TranslationPortClient
    /** Opens the port that takes one picture to the recognition model. */
    connect: RecognitionConnect
    writeText?: (text: string) => Promise<void>
}

/** Mirrors `MAX_HISTORY_RESULT_LENGTH` without pulling its schema module into the shared page chunk; a test asserts both agree. */
export const REGION_RESULT_LIMIT = 400_000

const PROVIDER_MISSING: PublicError = { code: 'CONFIG_INVALID', message: 'No translation provider is configured yet.', retryable: false, reason: 'provider-missing' }
const SETTINGS_FAILED: PublicError = { code: 'CONFIG_INVALID', message: 'Could not read extension settings.', retryable: true, reason: 'settings-read-failed' }

/** Sending the same picture to the same model again cannot help. */
const NO_RETRY = /^(image-too-large|recognition-model-)/

function failure(reason: unknown, fallback: 'panel-open-failed' | 'handoff-failed'): PublicError {
    return isPublicErrorCarrier(reason) ? reason.error : { code: 'UNKNOWN', message: 'Could not transfer this task.', retryable: true, reason: fallback }
}

/** The site's own model travels with a handoff, even after its deletion: the side panel then explains the change. */
function siteTarget(projection: SettingsProjectionV1 | undefined): Pick<WorkbenchSnapshot, 'providerId' | 'modelId'> {
    return projection?.pageModel ? pageTarget(projection) : {}
}

/** Languages in effect for this site, or the target picked on the card; the workbench defaults apply when settings cannot be read. */
function languagePair(projection: SettingsProjectionV1 | undefined, target?: string): Pick<WorkbenchSnapshot, 'sourceLanguage' | 'targetLanguage' | 'autoTargets'> {
    const translation = projection?.translation
    if (!translation) return { sourceLanguage: 'auto', targetLanguage: 'zh-Hans' }
    const targetLanguage = target ?? translation.targetLanguage
    return { sourceLanguage: translation.sourceLanguage, targetLanguage,
        ...(targetLanguage === 'auto' ? { autoTargets: { ...translation.autoTargets } } : {}) }
}

/** Recognized text never exceeds what a workbench snapshot accepts. */
function limited(text: string): string {
    return countCodePoints(text) <= MAX_TRANSLATION_TEXT_CODE_POINTS ? text : Array.from(text).slice(0, MAX_TRANSLATION_TEXT_CODE_POINTS).join('')
}

function viewportSize(): Size {
    return { width: window.innerWidth, height: window.innerHeight }
}

/**
 * Area recognition overlay. Card mode recognizes, then translates once with the languages and model in effect for this
 * site; workbench mode hands the text to the side panel and shows only a status line, then closes. Every new box
 * cancels the previous round; a click outside the box closes the overlay. A model gets only a new box by itself; an
 * adjusted one waits for the user.
 */
export function RegionCaptureApp({ mode, image, preset, ocr, client, runtime, translation, connect, writeText = text => navigator.clipboard.writeText(text) }: RegionCaptureAppProps) {
    const t = useMessages(regionCaptureMessages)
    const common = useMessages(commonMessages)
    const [region, setRegion] = useState<Region | undefined>(preset)
    const [recognition, setRecognition] = useState<Recognition>('idle')
    /** Recognizes instead of this device. */
    const model = ocr.useModel ? ocr.model : undefined
    const [truncated, setTruncated] = useState(false)
    /** Remounts the card per recognition, so an unfinished edit or copy mark never outlives its text. */
    const [round, setRound] = useState(0)
    const [source, setSource] = useState('')
    const [phase, setPhase] = useState<Phase>('none')
    const [notice, setNotice] = useState<PublicError>()
    const [pageModel, setPageModel] = useState<PageModel>()
    const [handing, setHanding] = useState(false)
    const [dragging, setDragging] = useState(false)
    const [viewport, setViewport] = useState(viewportSize)
    const run = useTranslation(translation)
    const { start, cancel, getState } = run
    const work = useRef(0)
    const recognition$ = useRef<AbortController | undefined>(undefined)
    const projection = useRef<SettingsProjectionV1 | undefined>(undefined)
    /** Picked on the card for this area only. */
    const target = useRef<string | undefined>(undefined)
    const handingRef = useRef(false)

    const stop = useCallback((): number => {
        recognition$.current?.abort()
        recognition$.current = undefined
        cancel()
        setPhase('none')
        setNotice(undefined)
        return ++work.current
    }, [cancel])

    const translate = useCallback(async (text: string, token: number, refresh: boolean): Promise<void> => {
        setPhase('preparing')
        let settings: SettingsProjectionV1
        try {
            settings = await runtime.getSettingsProjection()
        } catch (reason) {
            if (token === work.current) { setPhase('none'); setNotice(isPublicErrorCarrier(reason) ? reason.error : SETTINGS_FAILED) }
            return
        }
        if (token !== work.current) return
        projection.current = settings
        if (!settings.hasDefaultProvider) { setPhase('none'); setNotice(PROVIDER_MISSING); return }
        const payload: TranslationStartMessageV1['payload'] = {
            text, ...languagePair(settings, target.current), actionId: 'translate', ...pageTarget(settings),
        }
        const chosen = requestPageModel(settings, payload)
        setPageModel(chosen === 'missing' ? undefined : chosen)
        if (chosen === 'missing') { setPhase('none'); setNotice(SITE_MODEL_GONE); return }
        setPhase('run')
        start(payload, refresh)
    }, [runtime, start])

    const handoffToWorkbench = useCallback(async (text: string, token: number): Promise<void> => {
        const settings = await runtime.getSettingsProjection().catch(() => undefined)
        if (token !== work.current) return
        try {
            await client.handoff({ text: limited(text), ...languagePair(settings), ...siteTarget(settings), actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }, false)
        } catch (reason) {
            if (token === work.current) setNotice(failure(reason, 'handoff-failed'))
            return
        }
        if (token === work.current) client.close()
    }, [client, runtime])

    const recognizeArea = useCallback((area: Region): void => {
        const token = stop()
        target.current = undefined
        setSource('')
        setRound(token)
        const refuse = (error: PublicError): void => { setRecognition('refused'); setNotice(error) }
        if (model?.missing) { refuse(RECOGNITION_MODEL_GONE); return }
        const controller = new AbortController()
        recognition$.current = controller
        setRecognition('running')
        void recognize(image, area, model ? modelEngine(connect, model) : localEngine(ocr.language), controller.signal).then((outcome) => {
            if (token !== work.current || outcome === 'stopped') return
            recognition$.current = undefined
            if (typeof outcome === 'string') { setRecognition(outcome); return }
            if ('error' in outcome) { refuse(outcome.error); return }
            const text = outcome.text.trim()
            setRecognition('done')
            setSource(text)
            setTruncated(outcome.truncated === true)
            if (mode === 'workbench') void handoffToWorkbench(text, token)
            else void translate(text, token, false)
        })
    }, [stop, image, ocr.language, model, connect, mode, handoffToWorkbench, translate])

    // The right-clicked image starts at once; StrictMode's second mount simply replaces the first round.
    const [initial] = useState(() => ({ preset, recognizeArea }))
    useEffect(() => {
        if (initial.preset) initial.recognizeArea(initial.preset)
        return () => { recognition$.current?.abort(); work.current += 1 }
    }, [initial])

    useEffect(() => {
        const onResize = (): void => setViewport(viewportSize())
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
    }, [])

    const change = (area: Region, done: boolean, drawn: boolean): void => {
        setRegion(area)
        if (!done) return
        if (drawn || !model) recognizeArea(area)
        else { setRecognition('adjusted'); setRound(work.current) }
    }
    const adjusting = (): void => {
        stop()
        setRecognition('idle')
    }
    const again = (): void => {
        if (!region) return
        // The pressed button goes away with its card; the box takes the focus.
        document.querySelector<HTMLElement>('.region-move')?.focus({ preventScroll: true })
        recognizeArea(region)
    }
    /** A click on the frozen page outside the box leaves. */
    const blank = (): void => { if (region) client.close() }

    const translateText = (text: string, refresh: boolean): void => {
        cancel()
        setNotice(undefined)
        setSource(text)
        void translate(text, ++work.current, refresh)
    }
    const translateInto = (language: string): void => {
        target.current = language
        translateText(source, false)
    }
    const stopTranslation = (): void => {
        if (phase === 'preparing') { work.current += 1; setPhase('stopped') }
        else cancel()
    }
    const view: ResultView | undefined = phase === 'run' ? run.state : phase === 'preparing' ? { status: 'connecting', text: '' } : phase === 'stopped' ? { status: 'cancelled', text: '' } : undefined

    // Synchronous so the worker can open the side panel inside this click.
    const openInPanel = (text: string): void => {
        if (handingRef.current || recognition !== 'done') return
        const current = getState()
        const input = phase === 'run' ? current.input : undefined
        const same = input?.text === text
        const pair = input ? { sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage,
            ...(input.targetLanguage === 'auto' && input.autoTargets ? { autoTargets: { ...input.autoTargets } } : {}) } : languagePair(projection.current, target.current)
        const resolution = same ? current.resolution : undefined
        const snapshot: WorkbenchSnapshot = {
            text: limited(text), ...pair,
            ...(same && current.language ? { language: { ...current.language } } : {}),
            ...(resolution ? { providerId: resolution.providerId, modelId: resolution.modelId } : input?.providerId ? { providerId: input.providerId, ...(input.modelId ? { modelId: input.modelId } : {}) } : siteTarget(projection.current)),
            actionId: 'translate',
            result: same ? current.text.slice(0, REGION_RESULT_LIMIT) : '',
            outputRenderingFormat: same ? current.outputRenderingFormat : 'inherit',
            ...(same && current.text.length > REGION_RESULT_LIMIT ? { resultTruncated: true } : same && current.truncated !== undefined ? { resultTruncated: current.truncated } : {}),
            status: !same ? 'idle' : current.status === 'connecting' || current.status === 'streaming' ? 'cancelled' : current.status,
        }
        handingRef.current = true
        setHanding(true)
        setNotice(undefined)
        const token = work.current
        client.handoff(snapshot, true).then(() => {
            cancel()
            client.close()
        }, (reason: unknown) => {
            if (token === work.current) setNotice(failure(reason, 'panel-open-failed'))
        }).finally(() => { handingRef.current = false; setHanding(false) })
    }

    const receiver = model && !model.missing ? { provider: model.providerName, model: model.modelId } : undefined
    const named = receiver && t.t('status.model', receiver)
    const ended = recognition === 'empty' || recognition === 'failed' || recognition === 'timeout' || recognition === 'refused'
    const status = recognition === 'running' ? receiver ? t.t('status.recognizingModel', receiver) : t.t('status.recognizing')
        : recognition === 'adjusted' || recognition === 'empty' || recognition === 'failed' || recognition === 'timeout' ? t.t(`status.${recognition}`) : undefined
    const line = mode === 'workbench' ? notice ? errorText(notice, common) : status : undefined
    // On this device a new or moved box recognizes by itself, so there is nothing to offer.
    const actions = model && (ended || recognition === 'adjusted') ? <CardRecovery t={common} retryLabel={recognition === 'adjusted' ? t.t('action.again') : undefined} retryTitle={named}
        onRetry={NO_RETRY.test(notice?.reason ?? '') ? undefined : again} onOptions={notice?.code === 'CONFIG_INVALID' ? () => void runtime.openOptions() : undefined} /> : undefined
    const box = region ? toViewportBox(image, { left: 0, top: 0, ...viewport }, region) : undefined
    const showCard = box !== undefined && !dragging && (mode === 'workbench' ? line !== undefined : recognition !== 'idle')
    const card = useRef<HTMLElement>(null)
    const [cardSize, setCardSize] = useState<Size>()
    useLayoutEffect(() => {
        const element = card.current
        if (!element) { setCardSize(undefined); return }
        const measure = (): void => {
            const { width, height } = element.getBoundingClientRect()
            setCardSize(previous => previous?.width === width && previous.height === height ? previous : { width, height })
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [showCard, round])
    const place = box && cardSize ? placeCard(viewport, box, cardSize) : undefined
    const top = place?.y ?? 0
    const style = { left: place?.x ?? 0, top, '--limid-y': `${top}px`, visibility: place ? 'visible' : 'hidden' } as CSSProperties

    return <main className="region-overlay">
        <RegionSelection image={image} region={region} hint={<>{t.t('hint')}{named ? <span>{named}</span> : null}</>} change={change} adjusting={adjusting} dragging={setDragging} blank={blank} />
        {!showCard ? null : mode === 'card'
            ? <ResultCard key={round} ref={card} style={style} menuAbove={top > (viewport.height - 52) / 2} status={recognition === 'refused' && notice ? <div className="region-card__status"><CardError error={notice} t={common} /></div> : status && <p className="region-card__status" role="status">{status}</p>}
                actions={actions} readBy={receiver && truncated ? t.t('status.modelLimited', receiver) : named} source={source} view={view} pageModel={phase === 'run' ? pageModel : undefined} notice={notice} pair={projection.current?.translation.autoTargets} handing={handing} writeText={writeText}
                onTranslate={translateText} onTarget={translateInto} onStop={stopTranslation} onOpenPanel={openInPanel} onOpenOptions={() => void runtime.openOptions()} onClose={() => client.close()} />
            : <p ref={card as RefObject<HTMLParagraphElement | null>} className="region-status" role={notice ? 'alert' : 'status'} style={style}>{line}{actions}</p>}
    </main>
}
