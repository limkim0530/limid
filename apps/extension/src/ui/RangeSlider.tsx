import type { CSSProperties } from 'react'

export interface RangeSliderProps {
    readonly id: string
    readonly label: string
    readonly value: number
    readonly min: number
    readonly max: number
    readonly step: number
    /** The value in words, beside the track and for assistive technology. */
    readonly text: string
    readonly onChange: (value: number) => void
}

/** The browser owns dragging, arrow keys and the range, so the value is always valid. */
export function RangeSlider({ id, label, value, min, max, step, text, onChange }: RangeSliderProps) {
    const filled = { '--filled': (value - min) / (max - min) } as CSSProperties
    return <span className="ui-range">
        <input id={id} type="range" aria-label={label} aria-valuetext={text} min={min} max={max} step={step} value={value} style={filled} onChange={event => onChange(event.currentTarget.valueAsNumber)} />
        <output htmlFor={id}>{text}</output>
    </span>
}
