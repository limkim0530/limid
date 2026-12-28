import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { PipetteIcon } from '../nav-icons'
import { hexToHsv, hsvToHex, parseHexColor, type Hsv } from '../color-space'
import { isControlClick } from '../control-click'

export interface ColorPickerProps {
    /** Lowercase `#rrggbb`. */
    readonly value: string
    readonly disabled?: boolean
    readonly labels: {
        readonly area: string
        /** Both percentages in words, because a slider can only report one number. */
        readonly areaValue: (saturation: number, brightness: number) => string
        readonly hue: string
        readonly code: string
        readonly screen: string
    }
    readonly onChange: (value: string) => void
}

/** Chrome's screen color picker; TypeScript's DOM library does not describe it yet. */
type ScreenPicker = new () => { open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }> }
const screenPicker = (): ScreenPicker | undefined => (globalThis as { EyeDropper?: ScreenPicker }).EyeDropper

const share = (value: number): number => Math.max(0, Math.min(1, value))
const AREA_KEYS: Partial<Record<string, readonly [saturation: number, brightness: number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }

/** Page-only color choice: a saturation and brightness area, a hue slider, the color code and Chrome's screen picker. */
export function ColorPicker({ value, disabled = false, labels, onChange }: ColorPickerProps) {
    // The handles keep a hue and saturation that the color itself cannot hold, such as the hue of a grey.
    const [handles, setHandles] = useState<Hsv>(() => hexToHsv(value))
    const hsv = hsvToHex(handles) === value ? handles : hexToHsv(value, handles)
    const [typed, setTyped] = useState<string>()
    const latest = useRef(onChange)
    latest.current = onChange
    const picking = useRef<AbortController>(undefined)
    useEffect(() => () => picking.current?.abort(), [])

    const move = (next: Hsv): void => {
        setHandles(next)
        setTyped(undefined)
        const color = hsvToHex(next)
        if (color !== value) onChange(color)
    }
    const point = (event: PointerEvent<HTMLDivElement>): void => {
        const box = event.currentTarget.getBoundingClientRect()
        move({ h: hsv.h, s: share((event.clientX - box.left) / box.width), v: 1 - share((event.clientY - box.top) / box.height) })
    }
    const step = (event: KeyboardEvent): void => {
        const direction = AREA_KEYS[event.key]
        if (disabled || !direction || event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        const size = event.shiftKey ? .1 : .01
        move({ h: hsv.h, s: share(hsv.s + direction[0] * size), v: share(hsv.v + direction[1] * size) })
    }
    const pickFromScreen = async (Picker: ScreenPicker): Promise<void> => {
        const attempt = new AbortController()
        picking.current?.abort()
        picking.current = attempt
        try {
            const color = parseHexColor((await new Picker().open({ signal: attempt.signal })).sRGBHex)
            if (color && !attempt.signal.aborted) latest.current(color)
        } catch {
            /* closed with Escape */
        }
    }

    const Picker = screenPicker()
    const saturation = Math.round(hsv.s * 100), brightness = Math.round(hsv.v * 100)
    const colors = { '--picked': value, '--hue': `hsl(${Math.round(hsv.h)} 100% 50%)`, '--saturation': hsv.s, '--brightness': hsv.v } as CSSProperties
    return <div className="color-picker" style={colors}>
        <div className="color-area" role="slider" tabIndex={disabled ? -1 : 0} aria-label={labels.area} aria-disabled={disabled}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={saturation} aria-valuetext={labels.areaValue(saturation, brightness)}
            onKeyDown={step}
            onPointerDown={event => {
                if (disabled || event.button !== 0 || isControlClick(event)) return
                event.currentTarget.setPointerCapture(event.pointerId)
                point(event)
            }}
            onPointerMove={event => { if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId)) point(event) }}>
            <span className="color-area-handle" />
        </div>
        <input className="color-hue" type="range" aria-label={labels.hue} min={0} max={359} step={1} value={Math.round(hsv.h) % 360} disabled={disabled}
            onChange={event => move({ ...hsv, h: event.currentTarget.valueAsNumber })} />
        <div className="color-code">
            <input type="text" aria-label={labels.code} value={typed ?? value.toUpperCase()} maxLength={9} spellCheck={false} autoComplete="off" disabled={disabled}
                aria-invalid={typed !== undefined && parseHexColor(typed) === undefined}
                onChange={event => {
                    const text = event.currentTarget.value, color = parseHexColor(text)
                    setTyped(text)
                    if (color && color !== value) onChange(color)
                }}
                onBlur={() => setTyped(undefined)} />
            {Picker ? <button type="button" aria-label={labels.screen} title={labels.screen} disabled={disabled} onClick={() => { void pickFromScreen(Picker) }}><PipetteIcon /></button> : null}
        </div>
    </div>
}
