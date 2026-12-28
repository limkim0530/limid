import type { ReactNode } from 'react'

export interface SegmentedControlProps<T extends string> {
    readonly name: string
    readonly label: string
    readonly value: T
    readonly options: readonly { readonly value: T; readonly label: ReactNode; readonly icon?: ReactNode }[]
    readonly disabled?: boolean
    readonly describedBy?: string
    readonly onChange: (value: T) => void
}

/** The browser owns radio selection, arrow keys and the single group Tab stop. */
export function SegmentedControl<T extends string>({ name, label, value, options, disabled, describedBy, onChange }: SegmentedControlProps<T>) {
    return <div className="ui-segments" role="radiogroup" aria-label={label} aria-describedby={describedBy}>
        {options.map(option => <label key={option.value} className="ui-segment">
            <input type="radio" name={name} value={option.value} checked={value === option.value} disabled={disabled}
                onChange={event => { if (event.currentTarget.checked) onChange(option.value) }} />
            <span>{option.icon}{option.label}</span>
        </label>)}
    </div>
}
