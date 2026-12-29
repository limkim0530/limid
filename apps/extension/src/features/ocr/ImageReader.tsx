import { useId, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS as limit } from '@limid/contracts'
import { errorText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'
import { ocrMessages } from '../../i18n/messages/ocr'
import type { RecognitionConnect } from '../../platform/chrome/runtime/recognition-port-client'
import { ChevronDownIcon, ChevronLeftIcon, ImageIcon, LockIcon } from '../../ui/icons'
import { PageSelect } from '../../ui/page-controls/PageSelect'
import { Preview } from './Preview'
import { useImageReader, type OcrView } from './use-image-reader'
import readerCss from './reader.css?inline'

/** `ocr` holds the configured defaults; the pickers change them for this image only. */
export interface ImageReaderProps { ocr: OcrView; connect: RecognitionConnect; accept: (text: string) => void; cancel?: () => void; openOptions: () => void }
export function ImageReader({ ocr, connect, accept, cancel, openOptions }: ImageReaderProps) {
    const t = useMessages(ocrMessages)
    const common = useMessages(commonMessages)
    const reader = useImageReader(() => window.confirm(t.t('confirm.discard')), ocr, connect)
    const file = useRef<HTMLInputElement>(null), paste = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), run = useRef<HTMLButtonElement>(null)
    const consumed = useRef(false), composition = useRef(false)
    const [composing, setComposing] = useState(false)
    const textId = useId(), hintId = useId()
    const { image, name, region, english, byModel, notice, text, truncated, review, importing, busy, loading, selected } = reader
    const { model } = ocr
    const receiver = { provider: model?.providerName ?? '', model: model?.modelId ?? '' }
    const place = <p className="ocr-local">{byModel ? t.t('import.model', receiver) : <><LockIcon />{t.t('import.local')}</>}</p>
    const count = countCodePoints(text ?? '')
    const allowed = !!text?.trim() && count <= limit && !composing && !loading
    useLayoutEffect(() => {
        if (importing) paste.current?.focus()
        else if (review) field.current?.focus()
        else run.current?.focus()
    }, [importing, review])
    const dragOver = (event: DragEvent) => {
        if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy' }
    }
    const preview = image && <div className="ocr-image">
        <Preview image={image} region={region} disabled={busy || loading || review} readOnly={review} change={reader.changeRegion} />
        <div className="ocr-preview-caption"><span>{t.t(review ? 'preview.recognized' : 'preview.adjust')}</span><span>{selected ? t.t('preview.size', { width: selected.width, height: selected.height }) : t.t('preview.none')}</span></div>
    </div>
    return <>
        <style>{readerCss}</style>
        <input hidden ref={file} type="file" accept="image/png,image/jpeg" disabled={busy} onChange={event => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (files.length) void reader.read(files)
        }} />
        <div className="ocr-content" onDragOver={dragOver} onDrop={event => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault(); void reader.read(Array.from(event.dataTransfer.files))
        }}>
            {importing ? <>
                <div ref={paste} tabIndex={0} className="ocr-import" role="group" aria-label={t.t('import.area')} onDragOver={event => event.preventDefault()} onDrop={event => {
                    if (event.dataTransfer.types.includes('Files')) return
                    event.preventDefault(); event.stopPropagation(); void reader.read([])
                }} onPaste={event => {
                    if (!event.nativeEvent.isTrusted) return
                    event.preventDefault(); void reader.read(Array.from(event.clipboardData.files))
                }}>
                    <span className="ocr-import-icon"><ImageIcon /></span><span>{t.t('import.area')}</span>
                    <span className="ocr-shortcut">{t.t('import.shortcut')} <kbd>Ctrl/Cmd + V</kbd></span>
                    <button onClick={() => file.current?.click()}>{t.t('import.choose')}</button>
                </div>
                <p className="ocr-format">{t.t('import.format')}</p>{place}
            </> : review ? <>
                <details className="ocr-original"><summary><ImageIcon /><span>{t.t('preview.original')}</span><ChevronDownIcon /></summary>{preview}</details>
                <div className="ocr-correction">
                    <label htmlFor={textId}>{t.t('review.label')}</label>
                    <textarea ref={field} id={textId} aria-describedby={hintId} rows={7} value={text ?? ''} onChange={event => reader.edit(event.target.value)}
                        onCompositionStart={() => { composition.current = true; setComposing(true) }} onCompositionEnd={() => { composition.current = false; setComposing(false) }} />
                    <div className="ocr-review-meta"><p id={hintId}>{t.t(truncated ? 'review.hintLimited' : 'review.hint')}</p><span className={count > limit ? 'over-limit' : ''}>{t.t('review.count', { count: count.toLocaleString(t.locale), limit: limit.toLocaleString(t.locale) })}</span></div>
                </div>
                <button className="accent small ocr-back" onClick={reader.back}><ChevronLeftIcon />{t.t('review.back')}</button>
            </> : image && <>
                <div className="ocr-file"><div className="ocr-file-info"><ImageIcon /><span className="ocr-filename" title={name}>{name}</span><span className="ocr-dimensions">{t.t('preview.size', { width: image.width, height: image.height })}</span></div>
                    <button className="accent small ocr-link" disabled={busy} onClick={reader.beginImport}>{t.t('import.change')}</button>
                </div>
                {preview}
                {selected && selected.width * selected.height > 4_000_000 && <p>{t.t('notice.large')}</p>}
                {model ? <div className="ocr-language"><span>{t.t('method.label')}</span><PageSelect label={t.t('method.label')} align="end" value={byModel ? 'model' : 'local'}
                    disabled={busy || loading} scope={image} onChange={value => reader.changeMethod(value === 'model')}
                    options={[{ value: 'local', label: t.t('method.local') }, { value: 'model', label: t.t('method.model') }]} /></div> : null}
                {byModel ? place : <div className="ocr-language"><span>{t.t('language.label')}</span><PageSelect label={t.t('language.label')} align="end" value={english ? 'en' : 'zh-Hans+en'}
                    disabled={busy || loading} scope={image} onChange={value => reader.changeLanguage(value === 'en')}
                    options={[{ value: 'zh-Hans+en', label: t.t('language.mixed') }, { value: 'en', label: t.t('language.english') }]} /></div>}
            </>}
            {notice && notice !== 'running' && <div className="ocr-notice" role="status">{typeof notice === 'string' ? t.t(`notice.${notice}`) : <>{errorText(notice.error, common)}
                {notice.error.code === 'CONFIG_INVALID' ? <button className="accent small ocr-link" onClick={openOptions}>{common.t('action.openSettings')}</button> : null}</>}</div>}
        </div>
        <div className="ocr-footer">
            {busy && <p role="status">{byModel ? t.t('notice.runningModel', receiver) : t.t('notice.running')}</p>}
            <div className="ocr-actions">
                {importing && image ? <button onClick={reader.cancelImport}>{t.t('import.cancelChange')}</button> : cancel && <button onClick={cancel}>{t.t('cancel')}</button>}
                {!importing && image && (review
                    ? <button className="primary" disabled={!allowed} onClick={() => { if (allowed && !composition.current && !consumed.current && text !== undefined) { consumed.current = true; accept(text) } }}>{t.t('review.accept')}</button>
                    : busy ? <button onClick={reader.stop}>{t.t('stop')}</button>
                        : <><button ref={run} className={text === undefined ? 'primary' : ''} disabled={!selected || loading} onClick={() => void reader.run()}>{t.t('recognize')}</button>
                            {text !== undefined && <button className="primary" disabled={loading} onClick={reader.continueReview}>{t.t('review.continue')}</button>}</>)}
            </div>
        </div>
    </>
}
