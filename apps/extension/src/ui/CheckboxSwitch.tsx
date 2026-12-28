import type { Ref } from 'react'

export interface CheckboxSwitchProps {
    readonly id?: string
    readonly label: string
    readonly checked: boolean
    readonly disabled?: boolean
    readonly describedBy?: string
    readonly inputRef?: Ref<HTMLInputElement>
    readonly onChange: (checked: boolean) => void
}

/** A visual switch keeps the existing native checkbox and its change semantics. */
export function CheckboxSwitch({ id, label, checked, disabled, describedBy, inputRef, onChange }: CheckboxSwitchProps) {
    return <label className="ui-switch">
        <input ref={inputRef} id={id} type="checkbox" aria-label={label} aria-describedby={describedBy} checked={checked} disabled={disabled}
            onChange={event => onChange(event.currentTarget.checked)} />
        <span aria-hidden="true" />
    </label>
}
