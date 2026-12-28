import type { WorkbenchSettings } from '@limid/contracts'
import { useLayoutEffect, useRef, useState } from 'react'
import type { RecognitionConnect } from '../../platform/chrome/runtime/recognition-port-client'
import type { Reading } from './engine'
import { decode, valid, type Region } from './image'
import { localEngine } from './local-engine'
import { modelEngine, RECOGNITION_MODEL_GONE } from './model-engine'
import { recognize, type Outcome } from './recognize'

export type ReaderNotice = Exclude<Outcome, Reading> | 'invalid' | 'loading' | 'running'
export type OcrView = WorkbenchSettings['ocr']
const sameRegion = (a: Region | undefined, b: Region) => a?.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** Owns temporary pixels, input changes and one cancellable decode/recognition attempt. */
export function useImageReader(confirmDiscard: () => boolean, { language, model, useModel }: OcrView, connect: RecognitionConnect) {
    const confirm = useRef(confirmDiscard)
    confirm.current = confirmDiscard
    const active = useRef(false)
    const operation = useRef<AbortController | undefined>(undefined)
    const phase = useRef<'loading' | 'running' | undefined>(undefined)
    const dirty = useRef(false)
    const [image, setImage] = useState<ImageBitmap>()
    const [name, setName] = useState('')
    const [region, setRegion] = useState<Region>()
    const [english, setEnglish] = useState(language === 'en')
    const [modelChosen, setModelChosen] = useState(useModel === true)
    // The settings may lose their model while the reader is open.
    const byModel = modelChosen && model !== undefined
    const [notice, setNotice] = useState<ReaderNotice>()
    const [text, setText] = useState<string>()
    const [truncated, setTruncated] = useState(false)
    const [review, setReview] = useState(false)
    const [importing, setImporting] = useState(true)
    const importOrigin = useRef(false)
    const busy = notice === 'running'
    const loading = notice === 'loading'
    const selected = image && region && valid(region, image) ? region : undefined
    useLayoutEffect(() => {
        active.current = true
        return () => { active.current = false; operation.current?.abort() }
    }, [])
    useLayoutEffect(() => () => image?.close(), [image])
    const discard = () => !dirty.current || confirm.current()
    function invalidate() {
        operation.current?.abort()
        phase.current = undefined
        setNotice(undefined)
        dirty.current = false
        setText(undefined)
        setReview(false)
    }
    async function read(files: File[]) {
        if (!active.current || phase.current === 'running') return
        operation.current?.abort()
        phase.current = undefined
        if (files.length !== 1 || !files[0]) { setNotice('invalid'); return }
        const file = files[0]
        const task = operation.current = new AbortController()
        const current = () => active.current && operation.current === task && !task.signal.aborted
        setNotice('loading')
        phase.current = 'loading'
        try {
            const bitmap = await decode(file, task.signal)
            if (!current()) { bitmap.close(); return }
            if (!discard()) { bitmap.close(); phase.current = undefined; setNotice(undefined); return }
            invalidate()
            setImage(bitmap)
            setName(file.name)
            setRegion({ x: 0, y: 0, width: bitmap.width, height: bitmap.height })
            setImporting(false)
        } catch { if (current()) { phase.current = undefined; setNotice('invalid') } }
    }
    function changeRegion(next: Region) {
        if (!image || phase.current || !valid(next, image) || sameRegion(region, next) || !discard()) return
        invalidate()
        setRegion(next)
    }
    function changeLanguage(next: boolean) {
        if (phase.current || next === english || !discard()) return
        invalidate()
        setEnglish(next)
    }
    function changeMethod(next: boolean) {
        if (phase.current || next === byModel || !discard()) return
        invalidate()
        setModelChosen(next)
    }
    async function run() {
        if (!active.current || importing || !image || !selected || phase.current || !discard()) return
        invalidate()
        if (byModel && model.missing) { setNotice({ error: RECOGNITION_MODEL_GONE }); return }
        const task = operation.current = new AbortController()
        phase.current = 'running'
        setNotice('running')
        const result = await recognize(image, selected, byModel ? modelEngine(connect, model) : localEngine(english ? 'en' : 'zh-Hans+en'), task.signal)
        if (!active.current || operation.current !== task || task.signal.aborted) return
        phase.current = undefined
        if (typeof result === 'string' || 'error' in result) setNotice(result)
        else { setNotice(undefined); setText(result.text); setTruncated(result.truncated === true); setReview(true) }
    }
    return {
        image, name, region, english, byModel, notice, text, truncated, review, importing, busy, loading, selected,
        read, changeRegion, changeLanguage, changeMethod, run,
        stop: () => { if (phase.current === 'running') { operation.current?.abort(); phase.current = undefined; setNotice('stopped') } },
        edit: (next: string) => { dirty.current = true; setText(next) },
        back: () => { setReview(false) },
        continueReview: () => { if (text !== undefined && !busy && !loading) setReview(true) },
        beginImport: () => {
            if (phase.current === 'running') return
            operation.current?.abort(); phase.current = undefined; setNotice(undefined)
            importOrigin.current = review; setImporting(true)
        },
        cancelImport: () => {
            if (!image || !importing) return
            operation.current?.abort(); phase.current = undefined; setNotice(undefined)
            setImporting(false); setReview(importOrigin.current)
        },
    }
}
