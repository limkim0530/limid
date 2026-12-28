import type { QuickCardLayout } from '@limid/contracts'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { quickMessages } from '../../i18n/messages/quick'
import { useMessages } from '../../i18n/react'
import { BackIcon, ForwardIcon, PinIcon, ExpandIcon, CollapseIcon, GearIcon, CloseIcon } from '../../ui/icons'

/**
 * Moves the card from its title bar. The mount owns the position, so the shell
 * only forwards native events: presses outside the title bar buttons, the moves
 * and the release of that pointer, and arrow keys on the focused handle.
 */
export interface CardMover {
    start(event: PointerEvent, handle: HTMLElement): void
    move(event: PointerEvent): void
    end(event: PointerEvent): void
    /** Arrow keys move the card and prevent the page from scrolling; other keys are left alone. */
    nudge(event: KeyboardEvent): void
}

interface Direction { from: string; hint: string; target: string; kind: string | undefined }

/** Task-owned header controls live in slots in the stable shell. */
export interface CardFrame {
    action: HTMLElement | null
    /** The target language button, next to the direction's source. */
    target: HTMLElement | null
    setDirection(value: Direction | undefined): void
    setStatus(status: string): void
    focusHandle(): void
}

const CardFrameContext = createContext<CardFrame>({ action: null, target: null, setDirection: () => undefined, setStatus: () => undefined, focusHandle: () => undefined })

/** The enclosing card's frame; outside a shell (unit tests of the content) the slots are absent and the status goes nowhere. */
export function useCardFrame(): CardFrame {
    return useContext(CardFrameContext)
}

export interface QuickCardShellProps {
    /** The effective layout of the current content. */
    layout: QuickCardLayout
    pinned: boolean
    active?: boolean
    onTogglePin: () => void
    /** Only a user-expanded compact card can collapse. */
    collapsible?: boolean
    onExpand: () => void
    onOpenSettings?: () => void
    onClose: () => void
    mover: CardMover
    sizing?: (slot: HTMLDivElement | null) => void
    /** Each new value moves focus to the handle: the focused content was replaced in place. */
    focusRequest?: number
    navigation?: { canBack: boolean; canForward: boolean; focusRequest: number; navigate: (direction: -1 | 1) => boolean }
    children: ReactNode
}

/**
 * The part of the card that lives as long as the card: the title bar with the drag handle, pin, expand, settings and
 * close. The content area below is remounted for every in-place refresh and has its own error boundary, so the title
 * bar keeps working when the content fails.
 */
export function QuickCardShell({ layout, collapsible, pinned, active = true, onTogglePin, onExpand, onOpenSettings, onClose, mover, sizing, focusRequest = 0, navigation, children }: QuickCardShellProps) {
    const quick = useMessages(quickMessages)
    const common = useMessages(commonMessages)
    const [action, setAction] = useState<HTMLElement | null>(null)
    const [target, setTarget] = useState<HTMLElement | null>(null)
    const [direction, setDirection] = useState<Direction>()
    const [status, setStatus] = useState('idle')
    const handle = useRef<HTMLSpanElement>(null)
    const nav = useRef<HTMLElement>(null)
    const header = useRef<HTMLDivElement>(null)
    /** A press on the target button: it covers the middle of the bar, so moving it drags the card and only a still press opens the list. */
    const press = useRef<PointerEvent>(undefined)
    const activeRef = useRef(active)
    activeRef.current = active
    const frame = useMemo<CardFrame>(() => ({ action, target, setDirection, setStatus, focusHandle: () => { if (activeRef.current) handle.current?.focus() } }), [action, target])
    useEffect(() => { if (activeRef.current && focusRequest > 0) handle.current?.focus() }, [focusRequest])
    useLayoutEffect(() => { if (activeRef.current && navigation && navigation.focusRequest > 0) nav.current?.focus() }, [navigation?.focusRequest])
    const layoutLabel = quick.t(collapsible ? 'card.collapse' : 'card.expand')
    const pinLabel = pinned ? quick.t('card.unpin') : quick.t('card.pin')
    const release = (event: { nativeEvent: PointerEvent }): void => { mover.end(event.nativeEvent) }
    // The button is portalled in from the content, so its events pass the card but not the title bar.
    return (
        <div className="ai-card" role="dialog" aria-label={quick.t('card.title')} data-status={status} data-layout={layout}
            onPointerDown={event => {
                const button = event.target instanceof Element ? event.target.closest('.ai-card__target') : null
                press.current = button ? event.nativeEvent : undefined
                try { button?.setPointerCapture(event.pointerId) } catch { /* the pointer is already gone */ }
            }}
            onPointerMove={event => {
                const from = press.current
                if (!from || !header.current || Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) <= 4) return
                press.current = undefined
                mover.start(from, header.current)
                mover.move(event.nativeEvent)
            }}
            onPointerUp={() => { press.current = undefined }}
            onPointerCancel={() => { press.current = undefined }}
        >
            <div
                ref={header}
                className="ai-card__header"
                onPointerDown={(event) => {
                    if (event.target instanceof Element && event.target.closest('button, .ai-card__menu')) return
                    mover.start(event.nativeEvent, event.currentTarget)
                }}
                onPointerMove={(event) => { mover.move(event.nativeEvent) }}
                onPointerUp={release}
                onPointerCancel={release}
                onLostPointerCapture={release}
            >
                {navigation && (navigation.canBack || navigation.canForward) ? <nav ref={nav} className="ai-card__navigation" tabIndex={-1} aria-label={quick.t('session.label')}>
                {/* Keep the pressed slot mounted through pointerup and auxclick when Back becomes Forward. */}
                {([-1, 1] as const).filter(direction => direction < 0 ? navigation.canBack : navigation.canForward).map((direction, slot) => {
                    const back = direction === -1
                    const label = quick.t(back ? 'session.back' : 'session.forward')
                    return <button key={slot} type="button" className="ai-btn ai-btn--icon" disabled={!active}
                        aria-label={label} title={quick.t(back ? 'session.backHint' : 'session.forwardHint')} aria-keyshortcuts={back ? 'Control+[ Meta+[' : 'Control+] Meta+]'}
                        onClick={() => { if (navigation.navigate(direction)) nav.current?.focus() }}>
                        {back ? <BackIcon /> : <ForwardIcon />}
                    </button>
                })}
                </nav> : null}
                <div className="ai-card__slot" ref={setAction} />
                {/* The handle lies under the direction and fills the rest of the bar. */}
                <div className="ai-card__languages">
                    <span ref={handle} className="ai-card__handle" role="button" tabIndex={0} aria-label={quick.t('card.move')} aria-description={direction?.hint} title={direction?.hint ?? quick.t('card.move')} onKeyDown={event => mover.nudge(event.nativeEvent)} />
                    <span className={direction ? 'ai-card__direction result-language' : 'ai-card__direction'} data-target-language={direction?.target} data-source-kind={direction?.kind}>
                        {direction ? <span className="ai-card__from">{direction.from} → </span> : null}
                        <span className="ai-card__slot" ref={setTarget} />
                    </span>
                </div>
                <span className="ai-card__header-actions">
                    <button type="button" className="ai-btn ai-btn--icon ai-card__pin" aria-pressed={pinned} disabled={!active} onClick={onTogglePin} aria-label={pinLabel} title={pinLabel}><PinIcon /></button>
                    {layout === 'compact' || collapsible ? <button type="button" className="ai-btn ai-btn--icon ai-card__layout" disabled={!active} onClick={onExpand} aria-label={layoutLabel} title={layoutLabel}>{collapsible ? <CollapseIcon /> : <ExpandIcon />}</button> : null}
                    {layout !== 'compact' && onOpenSettings ? <button type="button" className="ai-btn ai-btn--icon ai-card__settings" disabled={!active} onClick={onOpenSettings} aria-label={quick.t('card.settings')} title={quick.t('card.settings')}><GearIcon /></button> : null}
                    <button type="button" className="ai-btn ai-btn--icon" onClick={onClose} aria-label={common.t('action.close')} title={common.t('action.close')}><CloseIcon /></button>
                </span>
            </div>
            <CardFrameContext.Provider value={frame}>{children}</CardFrameContext.Provider>
            <div className="ai-card__sizing" ref={sizing} />
        </div>
    )
}
