import { parseInlineSpeechDocument, type InlineSpeechAnchor, type InlineSpeechDocument } from '@limid/core/speech'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { InlineSpeechControls } from '../translation/inline-speech-controls'
import type { TranslationViewState } from '../translation/use-translation'
import { resolveSpeechLanguage, sourceSpeechLanguage } from './speech-language'
import type { SpeechOperation, useSpeech } from './use-speech'

interface InlineOwner { current(): boolean }
interface Snapshot {
    source: object
    lifecycle: object
    epoch: number
    owner: InlineOwner
    document: InlineSpeechDocument
    input: NonNullable<TranslationViewState['input']>
    text: string
}

/** Adapts a surface's actual task owner to its existing reader; never creates a synthesizer. */
export function useInlineResultSpeech({ reader, result, getState, source, owner, disabled, onStart }: {
    reader: ReturnType<typeof useSpeech>
    result: TranslationViewState
    getState: () => TranslationViewState
    source: object
    owner: InlineOwner | undefined
    disabled: boolean
    onStart?: () => void
}) {
    const sourceRef = useRef(source)
    sourceRef.current = source
    const usable = useRef({ disabled, available: reader.available })
    usable.current = { disabled, available: reader.available }
    const epoch = useRef(0)
    const activeLifecycle = useRef<object | undefined>(undefined)
    const [lifecycle, setLifecycle] = useState<object>()
    const active = useRef<{ snapshot: Snapshot; operation: SpeechOperation; id: string } | undefined>(undefined)
    const { speak, stop, getState: speechState } = reader
    const retire = useCallback((): void => {
        epoch.current += 1
        const operation = active.current?.operation
        active.current = undefined
        if (operation) stop(operation)
    }, [stop])
    useLayoutEffect(() => {
        const current = {}
        activeLifecycle.current = current
        setLifecycle(current)
        const hide = (): void => { if (activeLifecycle.current === current) retire() }
        window.addEventListener('pagehide', hide)
        return () => {
            window.removeEventListener('pagehide', hide)
            if (activeLifecycle.current === current) activeLifecycle.current = undefined
            const operation = active.current
            if (operation?.snapshot.lifecycle === current) { active.current = undefined; stop(operation.operation) }
        }
    }, [source, retire, stop])
    const eligible = reader.available && result.status === 'completed' && result.truncated !== true
    const document = useMemo(() => eligible ? parseInlineSpeechDocument(result.text) : undefined, [eligible, result.text])
    const snapshot = useMemo((): Snapshot | undefined => document && owner && lifecycle && result.input ? {
        source, lifecycle, epoch: epoch.current, owner, document, input: result.input, text: result.text,
    } : undefined, [source, lifecycle, owner, document, result.input, result.text, epoch.current])
    const current = useCallback((candidate: Snapshot): boolean => {
        const result = getState()
        return usable.current.available && !usable.current.disabled && sourceRef.current === candidate.source && activeLifecycle.current === candidate.lifecycle && epoch.current === candidate.epoch
            && candidate.owner.current() && result.status === 'completed' && result.truncated !== true
            && result.input === candidate.input && result.text === candidate.text
    }, [getState])
    useLayoutEffect(() => {
        const operation = active.current
        if (!operation) return
        if (!current(operation.snapshot)) { active.current = undefined; stop(operation.operation) }
        else if (speechState().operation !== operation.operation) active.current = undefined
    })
    const toggle = (anchor: InlineSpeechAnchor): void => {
        if (!snapshot || !current(snapshot) || !snapshot.document.anchors.includes(anchor) || snapshot.text.slice(anchor.start, anchor.end) !== anchor.text) return
        const previous = active.current
        const now = speechState()
        if (previous?.id === anchor.id && previous.operation === now.operation && now.status === 'speaking' && current(previous.snapshot)) {
            active.current = undefined
            stop(previous.operation)
            return
        }
        onStart?.()
        const { language } = getState()
        const operation = speak(`inline:${anchor.id}`, anchor.text, snapshot.document.languageRole === 'source'
            ? sourceSpeechLanguage(snapshot.input.sourceLanguage, language, anchor.text)
            : resolveSpeechLanguage(language?.targetLanguage ?? snapshot.input.targetLanguage, anchor.text))
        active.current = { snapshot, operation, id: anchor.id }
    }
    const operation = active.current
    const ownsState = operation && current(operation.snapshot) && reader.state.operation === operation.operation
    const controls: InlineSpeechControls | undefined = snapshot ? {
        document: snapshot.document, disabled,
        activeId: ownsState && reader.state.status === 'speaking' ? operation.id : undefined,
        onToggle: toggle,
        onUnavailable: () => {
            if (current(snapshot) && active.current?.snapshot === snapshot) retire()
        },
    } : undefined
    return { controls, retire, failureReason: ownsState && reader.state.status === 'failed' ? reader.state.reason : undefined }
}
