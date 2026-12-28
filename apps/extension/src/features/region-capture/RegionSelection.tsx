import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useMessages } from '../../i18n/react'
import { regionCaptureMessages } from '../../i18n/messages/region-capture'
import { isControlClick } from '../../ui/control-click'
import { moveRegion, regionFromPoints, resizeRegion, valid, type Handle, type Point, type Region } from '../ocr/image'
import { toImagePoint } from './geometry'

const HANDLES: readonly Handle[] = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left']
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']

interface Drag {
    id: number
    element: Element
    bounds: DOMRect
    x: number
    y: number
    kind: Handle | 'move' | 'draw'
    region?: Region
    from?: Point
    /** The pointer left the click distance at least once. */
    moved: boolean
}

/** A press that stays within this many CSS pixels is a click, not a drag. */
export const CLICK_DISTANCE = 4

export interface RegionSelectionProps {
    image: ImageBitmap
    region: Region | undefined
    /** Shown while there is no box. */
    hint: ReactNode
    /** `done` is false while arrow keys are still held: show the box, do not recognize yet. `drawn` marks a new box. */
    change: (region: Region, done: boolean, drawn: boolean) => void
    /** A pointer drag or key press started: the previous recognition is no longer wanted. */
    adjusting: () => void
    /** Reports whether a pointer drag is in progress, so the card can step aside. */
    dragging: (active: boolean) => void
    /** A click on the frozen page outside the box. */
    blank: () => void
}

const percent = (value: number, total: number): string => `${value / total * 100}%`

/**
 * The frozen page and the area box: drag on the page to draw, inside the box to move it, on a corner or edge
 * to resize it. Arrow keys move the focused box, corner or edge; Shift moves ten pixels.
 */
export function RegionSelection({ image, region, hint, change, adjusting, dragging, blank }: RegionSelectionProps) {
    const t = useMessages(regionCaptureMessages)
    const canvas = useRef<HTMLCanvasElement>(null)
    const drag = useRef<Drag | undefined>(undefined)
    const held = useRef(false)
    // `null` hides the box while a new one is still under the minimum size.
    const [pending, setPending] = useState<Region | null>()
    const hintId = useId()

    useLayoutEffect(() => {
        const element = canvas.current
        if (!element) return
        element.width = image.width; element.height = image.height
        element.getContext('2d')?.drawImage(image, 0, 0)
        return () => { element.width = 0 }
    }, [image])

    const cancel = (): void => {
        const current = drag.current
        drag.current = undefined
        if (current?.element.hasPointerCapture(current.id)) current.element.releasePointerCapture(current.id)
        setPending(undefined)
        if (current) dragging(false)
    }

    const begin = (event: PointerEvent, kind: Drag['kind'], current?: Region): void => {
        // A box removed under the pointer (its text reached the side panel) ends without another pointer event.
        if (!event.isPrimary || event.button !== 0 || isControlClick(event) || drag.current?.element.isConnected) return
        const bounds = canvas.current?.getBoundingClientRect()
        if (!bounds?.width || !bounds.height) return
        event.preventDefault()
        if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, element: event.currentTarget, bounds, x: event.clientX, y: event.clientY, kind, moved: false,
            ...(current ? { region: current } : {}),
            ...(kind === 'draw' ? { from: toImagePoint(image, bounds, event.clientX, event.clientY) } : {}) }
        dragging(true)
    }
    const move = (event: PointerEvent): void => {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        // Losing the window focus does not end a drag: the first press after a click in the side panel moves the
        // focus here and back within a millisecond. A release we never saw does end it.
        if (event.type === 'pointermove' && event.buttons === 0) { cancel(); return }
        const bounds = canvas.current?.getBoundingClientRect()
        if (!bounds?.width || !bounds.height || bounds.x !== start.bounds.x || bounds.y !== start.bounds.y
            || bounds.width !== start.bounds.width || bounds.height !== start.bounds.height) { cancel(); return }
        let next: Region | undefined
        if (start.kind === 'draw' && start.from) {
            next = regionFromPoints(image, start.from, toImagePoint(image, bounds, event.clientX, event.clientY))
        } else if (start.region) {
            const dx = (event.clientX - start.x) / bounds.width * image.width, dy = (event.clientY - start.y) / bounds.height * image.height
            next = start.kind === 'move' ? moveRegion(image, start.region, dx, dy) : start.kind === 'draw' ? undefined : resizeRegion(image, start.region, start.kind, dx, dy)
        }
        start.moved ||= Math.abs(event.clientX - start.x) >= CLICK_DISTANCE || Math.abs(event.clientY - start.y) >= CLICK_DISTANCE
        if (event.type !== 'pointerup') { if (start.moved) setPending(next ?? null); return }
        cancel()
        // A click on the box keeps it; a drag under the minimum size is dropped.
        if (!start.moved) { if (start.kind === 'draw') blank() }
        else if (next) { adjusting(); change(next, true, start.kind === 'draw') }
    }
    const pointer = { onPointerMove: move, onPointerUp: move, onPointerCancel: cancel, onLostPointerCapture: cancel }

    const key = (event: KeyboardEvent<HTMLButtonElement>, kind: Handle | 'move', box: Region): void => {
        if (event.altKey || event.ctrlKey || event.metaKey || !ARROWS.includes(event.key)) return
        event.preventDefault()
        cancel()
        const step = event.shiftKey ? 10 : 1
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        const next = kind === 'move' ? moveRegion(image, box, dx, dy) : resizeRegion(image, box, kind, dx, dy)
        if (!held.current) adjusting()
        held.current = true
        change(next, false, false)
    }
    const release = (event: KeyboardEvent<HTMLButtonElement>, box: Region): void => {
        if (!ARROWS.includes(event.key) || !held.current) return
        held.current = false
        change(box, true, false)
    }

    const shown = pending === undefined ? region : pending ?? undefined
    const box = shown && valid(shown, image) ? shown : undefined
    const position = (x: number, y: number) => ({ left: percent(x, image.width), top: percent(y, image.height) })
    const handleAt = (handle: Handle, area: Region) => position(
        area.x + (handle.endsWith('left') ? 0 : handle.endsWith('right') ? area.width : area.width / 2),
        area.y + (handle.startsWith('top') ? 0 : handle.startsWith('bottom') ? area.height : area.height / 2))
    return <div className={box ? 'region-stage has-box' : 'region-stage'}>
        {/* Focusable only from code: drawing prevents the pointer's default focus change, so `begin` moves focus here. */}
        <canvas ref={canvas} className="region-capture" role="img" aria-label={t.t('capture')} tabIndex={-1}
            onPointerDown={event => begin(event, 'draw')} {...pointer} />
        {!box && pending === undefined ? <p className="region-hint" role="status">{hint}</p> : null}
        {box ? <>
            <span className="region-box" aria-hidden="true" style={{ ...position(box.x, box.y), width: percent(box.width, image.width), height: percent(box.height, image.height) }} />
            <button type="button" className="region-move" aria-label={t.t('selection.move')} aria-describedby={hintId}
                style={{ ...position(box.x, box.y), width: percent(box.width, image.width), height: percent(box.height, image.height) }}
                onPointerDown={event => begin(event, 'move', box)} {...pointer}
                onKeyDown={event => key(event, 'move', box)} onKeyUp={event => release(event, box)} />
            {HANDLES.map(handle => <button key={handle} type="button" className={`region-handle region-handle--${handle}`} data-handle={handle}
                aria-label={t.t(`handle.${handle}`)} aria-describedby={hintId} style={handleAt(handle, box)}
                onPointerDown={event => begin(event, handle, box)} {...pointer}
                onKeyDown={event => key(event, handle, box)} onKeyUp={event => release(event, box)} />)}
        </> : null}
        <p id={hintId} className="sr-only">{t.t('selection.keyboard')}</p>
    </div>
}
