import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { ImageReader, ImageReaderProps } from '../../src/features/ocr/ImageReader'
import { loadImageReader } from './load-image-reader'
import { CloseIcon, TextImageIcon } from '../../src/ui/icons'
import { useMessages } from '../../src/i18n/react'
import { ocrMessages } from '../../src/i18n/messages/ocr'

const connect: ImageReaderProps['connect'] = () => chrome.runtime.connect({ name: 'recognition.v1' })

export function ImageDialog({ cancel, ...props }: Pick<ImageReaderProps, 'ocr' | 'accept' | 'openOptions'> & { cancel: () => void }) {
    const t = useMessages(ocrMessages)
    const dialog = useRef<HTMLDialogElement>(null)
    const [Body, setBody] = useState<typeof ImageReader>()
    const [failed, setFailed] = useState(false)
    useLayoutEffect(() => {
        dialog.current?.showModal()
    }, [])
    useEffect(() => {
        if (failed) return
        let active = true
        void loadImageReader().then(module => {
            if (active) setBody(() => module.ImageReader)
        }).catch(() => { if (active) setFailed(true) })
        return () => { active = false }
    }, [failed])
    const close = () => { dialog.current?.close(); cancel() }
    return <dialog ref={dialog} aria-labelledby="ocr-title" className="ocr-reader"
        onCancel={event => {
            if (event.target !== event.currentTarget) { event.stopPropagation(); return }
            event.preventDefault(); close()
        }}
        onKeyDown={event => {
            event.stopPropagation()
            if (event.defaultPrevented || event.key !== 'Tab') return
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, summary, textarea, [tabindex]:not([tabindex="-1"])')).filter(el => el.getClientRects().length && !el.closest('[inert]'))
            const first = controls[0], last = controls.at(-1)
            if (event.target === (event.shiftKey ? first : last)) {
                event.preventDefault()
                ;(event.shiftKey ? last : first)?.focus()
            }
        }}>
        <div className="ocr-header">
            <span className="ocr-header-icon"><TextImageIcon /></span><div><strong id="ocr-title">{t.t('title')}</strong><p>{t.t('subtitle')}</p></div>
            <button className="quiet icon-button" aria-label={t.t('close')} title={t.t('close')} onClick={close}><CloseIcon /></button>
        </div>
        {Body ? <Body {...props} connect={connect} cancel={close} /> : failed
            ? <button className="ocr-loading" onClick={() => setFailed(false)}>{t.t('load.failed')}</button>
            : <span className="ocr-loading" role="status">{t.t('load.pending')}</span>}
    </dialog>
}
