import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon } from '../../ui/icons'

export interface PanelPopoverProps {
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly title: string
    readonly closeLabel: string
    readonly triggerLabel: string
    readonly triggerTitle?: string
    readonly triggerClassName: string
    readonly triggerContent: ReactNode
    readonly disabled: boolean
    readonly placement: 'bottom-start' | 'top-end'
    readonly overlay: RefObject<HTMLDivElement | null>
    readonly boundary: RefObject<HTMLElement | null>
    readonly fallbackFocus: RefObject<HTMLElement | null>
    readonly children: ReactNode
    readonly footer?: ReactNode
}

/** A single non-modal presentation layer. Task, requests, clipboard and data stay with their original owners. */
export function PanelPopover({ open, onOpenChange, title, closeLabel, triggerLabel, triggerTitle, triggerClassName, triggerContent, disabled, placement, overlay, boundary, fallbackFocus, children, footer }: PanelPopoverProps) {
    const id = useId()
    const trigger = useRef<HTMLButtonElement>(null)
    const layer = useRef<HTMLDivElement>(null)
    const [portalTarget, setPortalTarget] = useState(overlay.current)
    useLayoutEffect(() => { setPortalTarget(overlay.current) }, [overlay, open])
    const latest = useRef(onOpenChange)
    latest.current = onOpenChange
    const close = (restore: boolean): void => {
        const focused = trigger.current?.ownerDocument.activeElement
        const owned = focused === trigger.current || layer.current?.contains(focused ?? null)
        latest.current(false)
        if (!restore || !owned) return
        const anchor = trigger.current
        if (anchor?.isConnected && !anchor.disabled) anchor.focus()
        else if (fallbackFocus.current?.isConnected) fallbackFocus.current.focus()
    }
    const keyboard = (event: KeyboardEvent): void => {
        if (!open || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        close(true)
    }

    useLayoutEffect(() => {
        const anchor = trigger.current, floating = layer.current, bounds = boundary.current
        if (!open || !anchor || !floating || !bounds) return
        floating.style.visibility = 'hidden'
        const document = anchor.ownerDocument
        let live = true, sequence = 0
        let focusPending = anchor.closest<HTMLElement>('.ui-controls')?.dataset.inputModality === 'keyboard'
        const inside = (event: Event): boolean => event.composedPath().some(node => node === anchor || node === floating)
        const outside = (event: Event): void => { if (live && !inside(event)) latest.current(false) }
        const update = (): void => {
            if (!live) return
            const attempt = ++sequence
            const current = (): boolean => live && attempt === sequence && anchor.isConnected && floating.isConnected
            const rect = bounds.getBoundingClientRect(), reference = anchor.getBoundingClientRect()
            // More is anchored in the fixed footer, just outside the content rectangle.
            if (placement === 'bottom-start' && rect.width > 0 && rect.height > 0
                && (reference.bottom <= rect.top || reference.top >= rect.bottom || reference.right <= rect.left || reference.left >= rect.right)) {
                latest.current(false)
                return
            }
            void computePosition(anchor, floating, {
                strategy: 'fixed', placement,
                middleware: [offset(6), flip({ boundary: bounds, padding: 8 }), shift({ boundary: bounds, padding: 8, crossAxis: true }),
                    size({ boundary: bounds, padding: 8, apply: ({ availableWidth, availableHeight }) => {
                        if (!current()) return
                        const viewportWidth = document.documentElement.clientWidth > 0 ? document.documentElement.clientWidth : document.defaultView?.innerWidth ?? 292
                        floating.style.width = `${Math.max(0, Math.min(264, viewportWidth - 28, availableWidth))}px`
                        floating.style.maxHeight = `${Math.max(0, availableHeight)}px`
                    } }),
                ],
            }).then(position => {
                if (!current()) return
                floating.style.left = `${position.x}px`
                floating.style.top = `${position.y}px`
                floating.style.visibility = 'visible'
                floating.dataset.placement = position.placement
                if (!focusPending) return
                focusPending = false
                if (document.activeElement !== anchor) return
                const first = floating.querySelector<HTMLElement>('.panel-popover-body :is(button:not(:disabled), select:not(:disabled), input:not(:disabled))')
                    ?? floating.querySelector<HTMLButtonElement>('.panel-popover-close')
                first?.focus()
            }).catch(() => { if (current()) latest.current(false) })
        }
        const cleanup = autoUpdate(anchor, floating, update, { elementResize: typeof ResizeObserver !== 'undefined', layoutShift: typeof IntersectionObserver !== 'undefined' })
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
        observer?.observe(bounds)
        document.addEventListener('pointerdown', outside, true)
        document.addEventListener('focusin', outside)
        const viewport = document.defaultView?.visualViewport
        viewport?.addEventListener('resize', update)
        viewport?.addEventListener('scroll', update)
        return () => {
            live = false
            sequence += 1
            cleanup()
            observer?.disconnect()
            document.removeEventListener('pointerdown', outside, true)
            document.removeEventListener('focusin', outside)
            viewport?.removeEventListener('resize', update)
            viewport?.removeEventListener('scroll', update)
        }
    }, [open, placement, portalTarget, boundary])

    return <div className="panel-popover-anchor" onKeyDown={keyboard}>
        <button ref={trigger} type="button" className={triggerClassName} aria-label={triggerLabel} title={triggerTitle ?? triggerLabel}
            aria-haspopup="dialog" aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => latest.current(!open)}>{triggerContent}</button>
        {portalTarget ? createPortal(<div ref={layer} id={id} className="panel-popover" role="dialog" aria-labelledby={id + '-title'} hidden={!open} style={{ visibility: 'hidden' }}>
            <div className="panel-popover-title"><h3 id={id + '-title'}>{title}</h3>
                <button type="button" className="quiet icon-button panel-popover-close" aria-label={closeLabel} title={closeLabel}
                    onClick={() => close(trigger.current?.closest<HTMLElement>('.ui-controls')?.dataset.inputModality === 'keyboard')}><CloseIcon /></button>
            </div>
            <div className="panel-popover-body">{children}</div>
            {footer ? <div className="panel-popover-footer">{footer}</div> : null}
        </div>, portalTarget) : null}
    </div>
}
