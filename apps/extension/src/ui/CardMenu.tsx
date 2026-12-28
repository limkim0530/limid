import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { ChevronDownIcon } from './icons'

export interface CardMenuProps {
    trigger: RefObject<HTMLButtonElement | null>
    /** Classes of the wrapper and of the button. */
    className: string
    buttonClassName: string
    open: boolean
    disabled: boolean
    value: string
    /** Accessible name of the list. */
    label: string
    /** Accessible name and tooltip of the button. */
    title: string
    /** What the button shows. */
    text: string
    onOpen: (open: boolean) => void
    /**
     * For a long list: opens at the current item, arrow keys move, and Tab leaves it at once. `find` answers typed letters
     * with an item's value. Short menus keep the ordinary Tab order.
     */
    find?: (typed: string) => string | undefined
    children: ReactNode
}

/** Letters typed within this time belong to one search. */
const TYPING_GAP_MS = 800

/** A disclosure in the title bar of a floating card. The list lies inside the header, so it may extend beyond a short card. */
export function CardMenu({ trigger, className, buttonClassName, open, disabled, value, label, title, text, onOpen, find, children }: CardMenuProps) {
    const group = useRef<HTMLDivElement>(null)
    const menu = useRef<HTMLDivElement>(null)
    const typed = useRef({ text: '', at: 0 })
    const long = find !== undefined

    useLayoutEffect(() => {
        if (!open) return
        const outside = (event: Event): void => {
            if (group.current && !event.composedPath().includes(group.current)) onOpen(false)
        }
        document.addEventListener('pointerdown', outside, true)
        return () => document.removeEventListener('pointerdown', outside, true)
    }, [open, onOpen])

    useLayoutEffect(() => {
        const list = menu.current, button = trigger.current
        if (!open || !list || !button) return
        // Below its own button, but inside the card.
        const width = (list.offsetParent as HTMLElement | null)?.clientWidth ?? 0
        list.style.left = `${Math.max(8, Math.min(button.offsetLeft, width - list.offsetWidth - 8))}px`
        if (!long) return
        typed.current = { text: '', at: 0 }
        const current = list.querySelector<HTMLElement>('[aria-current=true]') ?? list.querySelector('button')
        current?.focus({ preventScroll: true })
        if (current) list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2
    }, [open, long, trigger])

    const onKeyDown = (event: KeyboardEvent): void => {
        const list = menu.current
        if (!list || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onOpen(false)
            trigger.current?.focus()
            return
        }
        if (!find || event.ctrlKey || event.metaKey || event.altKey) return
        const items = [...list.querySelectorAll('button')]
        const at = items.findIndex(item => item === event.target)
        const steps: Partial<Record<string, number>> = { ArrowDown: at + 1, ArrowUp: at < 0 ? items.length - 1 : at - 1, Home: 0, End: items.length - 1 }
        let next = items[Math.max(0, Math.min(items.length - 1, steps[event.key] ?? -1))]
        if (steps[event.key] === undefined) {
            if (event.key.length !== 1 || event.key === ' ') return
            const recent = event.timeStamp - typed.current.at < TYPING_GAP_MS
            typed.current = { text: (recent ? typed.current.text : '') + event.key.toLowerCase(), at: event.timeStamp }
            const found = find(typed.current.text)
            next = items.find(item => item.dataset.value === found)
        }
        event.preventDefault()
        next?.focus()
    }

    return <div className={className} ref={group} onKeyDown={onKeyDown} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) onOpen(false)
    }}>
        <button ref={trigger} type="button" className={`ai-btn ${buttonClassName}`} data-value={value} title={title} aria-label={title}
            disabled={disabled} aria-expanded={open} onClick={() => onOpen(!open)}>
            <span>{text}</span><ChevronDownIcon />
        </button>
        {open ? <div className="ai-card__menu" data-long={long ? '' : undefined} ref={menu} role="group" aria-label={label} tabIndex={-1}>{children}</div> : null}
    </div>
}
