import * as Select from '@radix-ui/react-select'
import { forwardRef, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { inertOutsidePageSelect, isPageSelectInert } from './page-select-inert'
import { captureControlScope, sameControlScope } from './page-control-scope'
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from '../icons'

export interface PageSelectOption {
    readonly value: string
    readonly label: string
    readonly disabled?: boolean
    readonly title?: string
}
export interface PageSelectGroup {
    readonly label: string
    readonly options: readonly PageSelectOption[]
}
export interface PageSelectProps {
    readonly value: string
    readonly options: readonly (PageSelectOption | PageSelectGroup)[]
    readonly label: string
    readonly placeholder?: string
    readonly disabled?: boolean
    readonly id?: string
    readonly describedBy?: string
    readonly className?: string
    readonly align?: 'start' | 'end'
    /** Semantic owner, independent of a freshly allocated options array or presentation changes. */
    readonly scope?: unknown
    readonly canStart?: (() => boolean) | undefined
    readonly 'data-settings-picker'?: boolean
    readonly 'data-settings-item-picker'?: boolean
    readonly onChange: (value: string) => void
}

interface Opening { readonly scope: unknown; readonly choices: string }

/** Page-only adapter. Business values and callbacks never depend on Radix's nonempty item tokens. */
export const PageSelect = forwardRef<HTMLButtonElement, PageSelectProps>(function PageSelect({
    value, options, label, placeholder = '', disabled = false, id, describedBy, className, align = 'start', scope, canStart,
    onChange, 'data-settings-picker': settingsPicker, 'data-settings-item-picker': itemPicker,
}, ref) {
    const seen = new Set<string>()
    const unique = (items: readonly PageSelectOption[]): PageSelectOption[] => items.filter(item => {
        if (seen.has(item.value)) return false
        seen.add(item.value)
        return true
    })
    const entries = options.flatMap<PageSelectOption | PageSelectGroup>(item => {
        if ('options' in item) {
            const items = unique(item.options)
            return items.length ? [{ label: item.label, options: items }] : []
        }
        return unique([item])
    })
    const items = entries.flatMap(item => 'options' in item ? item.options : [item])
    const selected = items.find(item => item.value === value)
    const unavailable = disabled || !items.some(item => !item.disabled)
    const choices = JSON.stringify(items.map(item => [item.value, !!item.disabled]))
    const trigger = useRef<HTMLButtonElement>(null)
    const content = useRef<HTMLDivElement>(null)
    const releaseInert = useRef<(() => void) | undefined>(undefined)
    const setTrigger = useCallback((node: HTMLButtonElement | null) => {
        trigger.current = node
        if (typeof ref === 'function') {
            ref(node)
        } else if (ref) ref.current = node
    }, [ref])
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null)
    useLayoutEffect(() => {
        setPortalTarget(trigger.current?.closest<HTMLElement>('dialog')
            ?? trigger.current?.closest<HTMLElement>('.panel-popover')
            ?? trigger.current?.closest<HTMLElement>('.ui-controls') ?? null)
    }, [])
    const [opening, setOpening] = useState<Opening | null>(null)
    const [focusedValue, setFocusedValue] = useState<string>()
    const ticket = useRef<Opening | null>(null)
    const lastOpening = useRef<Opening | null>(null)
    const restore = useRef(true)
    const latest = useRef({ scope, choices, items, value, unavailable, canStart, onChange })
    latest.current = { scope, choices, items, value, unavailable, canStart, onChange }
    const open = opening !== null && sameControlScope(opening.scope, scope) && opening.choices === choices && !unavailable

    const blocked = (): boolean => {
        const anchor = trigger.current
        if (!anchor?.isConnected || anchor.matches(':disabled') || anchor.closest('[hidden]')) return true
        // aria-hidden on siblings is also used by Radix while a menu is open; it is not CSS visibility.
        for (let node: HTMLElement | null = anchor; node; node = node.parentElement) {
            if (node.hasAttribute('inert') && !isPageSelectInert(node)) return true
            const style = anchor.ownerDocument.defaultView?.getComputedStyle(node)
            if (style?.display === 'none' || style?.visibility === 'hidden') return true
        }
        return latest.current.unavailable || latest.current.canStart?.() === false
    }
    const invalidate = (): void => {
        restore.current = false
        ticket.current = null
        setOpening(null)
    }
    useLayoutEffect(() => {
        if (opening && !open) invalidate()
    }, [opening, open])
    useLayoutEffect(() => () => { releaseInert.current?.(); releaseInert.current = undefined }, [open])
    useLayoutEffect(() => {
        if (!open) return
        const check = (): void => { if (blocked()) invalidate() }
        check()
        const observer = new MutationObserver(check)
        for (let node: HTMLElement | null = trigger.current; node; node = node.parentElement) {
            observer.observe(node, { attributes: true, attributeFilter: ['disabled', 'hidden', 'inert', 'style', 'class'] })
        }
        const resized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(check)
        if (trigger.current) resized?.observe(trigger.current)
        window.addEventListener('resize', check)
        return () => { observer.disconnect(); resized?.disconnect(); window.removeEventListener('resize', check) }
    }, [open, choices])

    const changeOpen = (next: boolean): void => {
        if (next) {
            if (blocked()) return
            const nextTicket = { scope: captureControlScope(latest.current.scope), choices: latest.current.choices }
            const current = latest.current
            setFocusedValue(current.items.find(item => item.value === current.value && !item.disabled)?.value ?? current.items.find(item => !item.disabled)?.value)
            restore.current = true
            ticket.current = nextTicket
            lastOpening.current = nextTicket
            setOpening(nextTicket)
        } else {
            ticket.current = null
            setOpening(null)
        }
    }
    const choose = (token: string): void => {
        const current = latest.current, active = ticket.current
        if (!active || !sameControlScope(active.scope, current.scope) || active.choices !== current.choices || blocked() || !token.startsWith('v:')) return
        const businessValue = token.slice(2)
        const item = current.items.find(option => option.value === businessValue)
        if (item && !item.disabled && businessValue !== current.value) current.onChange(businessValue)
    }
    const tabStop = items.find(item => item.value === focusedValue && !item.disabled)?.value
        ?? (selected && !selected.disabled ? selected.value : items.find(item => !item.disabled)?.value)
    const renderItem = (item: PageSelectOption) => <Select.Item key={item.value} value={'v:' + item.value}
        disabled={item.disabled} tabIndex={item.disabled ? undefined : item.value === tabStop ? 0 : -1}
        onFocus={() => { if (ticket.current) setFocusedValue(item.value) }} className="page-select-item" data-value={item.value} title={item.title ?? item.label}>
        <Select.ItemIndicator className="page-select-check"><CheckIcon /></Select.ItemIndicator>
        <Select.ItemText>{item.label}</Select.ItemText>
    </Select.Item>

    const closingOpening = opening ?? lastOpening.current
    return <Select.Root value={selected ? 'v:' + value : ''} open={open} onOpenChange={changeOpen} onValueChange={choose} disabled={unavailable}>
        <Select.Trigger ref={setTrigger} id={id} aria-label={label} aria-describedby={describedBy}
            data-settings-picker={settingsPicker} data-settings-item-picker={itemPicker} data-value={value} value={value}
            className={className ? `page-select-trigger ${className}` : 'page-select-trigger'} title={selected?.title ?? selected?.label ?? placeholder}>
            <span className="page-select-value"><Select.Value placeholder={placeholder} /></span>
            <Select.Icon className="page-select-arrow"><ChevronDownIcon /></Select.Icon>
        </Select.Trigger>
        <Select.Portal container={portalTarget}>
            <Select.Content ref={content} aria-label={label} onFocusCapture={() => {
                if (content.current && !releaseInert.current) releaseInert.current = inertOutsidePageSelect(content.current)
            }} className="page-select-content" position="popper" side="bottom" align={align} sideOffset={4} collisionPadding={8}
                onEscapeKeyDown={event => event.stopPropagation()}
                onPointerDownOutside={() => { restore.current = false }}
                onCloseAutoFocus={event => {
                    const anchor = trigger.current, focused = anchor?.ownerDocument.activeElement
                    // Radix restores on a timer; a newer interaction already owns its visible focus.
                    const focusIsCurrent = focused === anchor || focused === anchor?.ownerDocument.body || content.current?.contains(focused ?? null)
                    if (!restore.current || lastOpening.current !== closingOpening || ticket.current !== null || blocked() || !focusIsCurrent) event.preventDefault()
                }}>
                <Select.ScrollUpButton className="page-select-scroll"><ChevronUpIcon /></Select.ScrollUpButton>
                <Select.Viewport className="page-select-viewport">
                    {entries.map((item, index) => 'options' in item ? <Select.Group key={'group:' + String(index)}>
                        <Select.Label className="page-select-group-label">{item.label}</Select.Label>
                        {item.options.map(renderItem)}
                    </Select.Group> : renderItem(item))}
                </Select.Viewport>
                <Select.ScrollDownButton className="page-select-scroll"><ChevronDownIcon /></Select.ScrollDownButton>
            </Select.Content>
        </Select.Portal>
    </Select.Root>
})
