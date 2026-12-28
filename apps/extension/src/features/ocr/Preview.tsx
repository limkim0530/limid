import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useMessages } from '../../i18n/react'
import { ocrMessages } from '../../i18n/messages/ocr'
import { isControlClick } from '../../ui/control-click'
import { moveRegion, resizeRegion, valid, type Corner, type Region } from './image'

/** `move` drags the whole selection; a corner resizes it. */
interface Drag { id: number; bounds: DOMRect; x: number; y: number; handle: Corner | 'move'; region: Region; element: HTMLButtonElement }
const corners: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
export interface PreviewProps { image: ImageBitmap; region: Region | undefined; change: (region: Region) => void; disabled: boolean; readOnly?: boolean }

export function Preview({ image, region, change, disabled, readOnly = false }: PreviewProps) {
    const t = useMessages(ocrMessages)
    const canvas = useRef<HTMLCanvasElement>(null)
    const drag = useRef<Drag | undefined>(undefined)
    const [pending, setPending] = useState<Region>()
    const [showHint, setShowHint] = useState(false)
    const hintId = useId()
    function cancel() {
        const start = drag.current
        drag.current = undefined
        if (start?.element.hasPointerCapture(start.id)) start.element.releasePointerCapture(start.id)
        setPending(undefined)
    }
    useLayoutEffect(() => {
        const element = canvas.current
        if (!element) return
        element.width = image.width; element.height = image.height
        element.getContext('2d')?.drawImage(image, 0, 0)
        return () => { drag.current = undefined; element.width = 0 }
    }, [image])
    useLayoutEffect(() => { setShowHint(false) }, [image, disabled])
    useLayoutEffect(cancel, [image, region, disabled])
    useEffect(() => { window.addEventListener('blur', cancel); return () => window.removeEventListener('blur', cancel) }, [])
    function move(event: PointerEvent<HTMLButtonElement>) {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        const bounds = canvas.current?.getBoundingClientRect()
        if (disabled || !bounds?.width || !bounds.height || bounds.x !== start.bounds.x || bounds.y !== start.bounds.y
            || bounds.width !== start.bounds.width || bounds.height !== start.bounds.height) { cancel(); return }
        const dx = (event.clientX - start.x) / bounds.width * image.width, dy = (event.clientY - start.y) / bounds.height * image.height
        const next = start.handle === 'move' ? moveRegion(image, start.region, dx, dy) : resizeRegion(image, start.region, start.handle, dx, dy)
        if (event.type === 'pointerup') { cancel(); change(next) } else setPending(next)
    }
    const begin = (event: PointerEvent<HTMLButtonElement>, handle: Drag['handle'], current: Region): void => {
        if (disabled || !event.isPrimary || event.button !== 0 || isControlClick(event) || drag.current) return
        const bounds = canvas.current?.getBoundingClientRect()
        if (!bounds?.width || !bounds.height) return
        event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, bounds, x: event.clientX, y: event.clientY, handle, region: current, element: event.currentTarget }
    }
    const arrow = (event: { key: string; shiftKey: boolean }) => {
        const step = event.shiftKey ? 10 : 1
        return { dx: event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, dy: event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0 }
    }
    const arrowKey = (event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => !disabled && !event.altKey && !event.ctrlKey && !event.metaKey
        && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
    const selected = pending ?? region
    const box = selected && valid(selected, image) ? selected : undefined
    return <div className="ocr-preview"><div className="ocr-frame">
        <div className="ocr-pixels"><canvas ref={canvas} role="img" aria-label={t.t('preview.image')} />
            {box && <span style={{ left: `${box.x / image.width * 100}%`, top: `${box.y / image.height * 100}%`, width: `${box.width / image.width * 100}%`, height: `${box.height / image.height * 100}%` }} />}
        </div>
        {box && !readOnly && <button type="button" className="ocr-move" disabled={disabled} aria-label={t.t('selection.move')} aria-describedby={hintId}
            style={{ left: `${box.x / image.width * 100}%`, top: `${box.y / image.height * 100}%`, width: `${box.width / image.width * 100}%`, height: `${box.height / image.height * 100}%` }}
            onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setShowHint(true) }}
            onPointerDown={event => begin(event, 'move', box)} onPointerMove={move} onPointerUp={move} onPointerCancel={cancel} onLostPointerCapture={cancel}
            onKeyDown={event => {
                if (!arrowKey(event)) return
                event.preventDefault(); cancel()
                const { dx, dy } = arrow(event)
                change(moveRegion(image, box, dx, dy))
            }} />}
        {box && !readOnly && corners.map(corner => <button key={corner} type="button" className={`ocr-corner ocr-corner--${corner}`} data-corner={corner} disabled={disabled}
            aria-label={t.t(`corner.${corner}`)} aria-describedby={hintId} style={{ left: `${(box.x + (corner.endsWith('right') ? box.width : 0)) / image.width * 100}%`, top: `${(box.y + (corner.startsWith('bottom') ? box.height : 0)) / image.height * 100}%` }}
            onFocus={event => {
                // Hiding the hint on blur would move the footer between mouse down and mouse up.
                if (event.currentTarget.matches(':focus-visible')) setShowHint(true)
            }}
            onPointerDown={event => begin(event, corner, box)} onPointerMove={move} onPointerUp={move} onPointerCancel={cancel} onLostPointerCapture={cancel}
            onKeyDown={event => {
                if (!arrowKey(event)) return
                event.preventDefault(); cancel()
                const { dx, dy } = arrow(event)
                change(resizeRegion(image, box, corner, dx, dy))
            }} />)}
        </div><p id={hintId} className={showHint ? 'ocr-keyboard-hint visible' : 'ocr-keyboard-hint'}>{t.t(readOnly ? 'selection.readOnly' : disabled ? 'selection.locked' : 'selection.keyboard')}</p>
    </div>
}
