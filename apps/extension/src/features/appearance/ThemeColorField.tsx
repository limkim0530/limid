import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import type { AppearanceSettings } from '@limid/contracts'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { CheckIcon, ChevronDownIcon, MoonIcon, SunIcon } from '../../ui/icons'
import { ColorPicker } from '../../ui/page-controls/ColorPicker'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { useGeneralExit } from '../settings/general-section-context'
import { deriveAccentPalette } from './accent-colors'
import { readableTint } from './background-tint'
import { DEFAULT_ACCENT_COLORS, matchedTint, THEME_PRESETS } from './theme-presets'

export interface ThemeColorFieldProps {
    readonly id: string
    readonly describedBy: string
    readonly value: AppearanceSettings
    readonly disabled: boolean
    readonly onChange: (value: AppearanceSettings) => void
}

const twoColors = (accent: string, tint: string): CSSProperties => ({ backgroundImage: `linear-gradient(135deg, ${accent} 50%, ${tint} 50%)` })
const SAMPLES = { light: SunIcon, dark: MoonIcon } as const

/** The accent and the background tint in one place. A missing tint means it is matched to the accent. */
export function ThemeColorField({ id, describedBy, value, disabled, onChange }: ThemeColorFieldProps) {
    const t = useMessages(optionsMessages)
    const popoverId = useId()
    const trigger = useRef<HTMLButtonElement>(null)
    const popover = useRef<HTMLDivElement>(null)
    const openSession = useRef(0)
    const [open, setOpen] = useState(0)
    const [part, setPart] = useState<'accent' | 'tint'>('accent')
    const { accentColor, backgroundTint } = value
    const tint = backgroundTint ?? matchedTint(accentColor)
    const preset = backgroundTint === undefined ? THEME_PRESETS.find(item => item.accent === accentColor) : undefined
    const current = preset ? t.t(`appearance.themeColor.preset.${preset.id}`) : accentColor?.toUpperCase() ?? t.t('appearance.themeColor.custom')
    const palette = accentColor === null ? DEFAULT_ACCENT_COLORS : deriveAccentPalette(accentColor)

    const change = (accent: string | null, nextTint: string | undefined): void => {
        const { backgroundTint: _previous, ...rest } = value
        onChange({ ...rest, accentColor: accent, ...(nextTint === undefined ? {} : { backgroundTint: nextTint }) })
    }
    const close = (): void => { if (open) popover.current?.hidePopover() }
    useGeneralExit(close)

    // The browser closes the popover and returns focus; only its place next to the button is computed here.
    useLayoutEffect(() => {
        const anchor = trigger.current, floating = popover.current
        if (!open || !anchor || !floating) return
        let live = true
        let focusPending = anchor.closest<HTMLElement>('.ui-controls')?.dataset.inputModality === 'keyboard'
        const update = (): void => {
            void computePosition(anchor, floating, {
                strategy: 'fixed', placement: 'bottom-end',
                // Beside the button only where it fits; otherwise it scrolls below or above, wherever there is more room.
                // Only a very low window lets it cover its button.
                middleware: [offset(6), flip(({ rects: { reference, floating: { width } } }) => ({ padding: 8, crossAxis: false, fallbackPlacements: reference.x >= width + 14 ? ['top-end', 'left'] : ['top-end'] })), shift(({ rects: { reference: { y, height } } }) => ({ padding: 8, crossAxis: Math.max(y, innerHeight - y - height) < 174 })), size({ padding: 8, apply: ({ availableHeight }) => { floating.style.maxHeight = `${Math.max(160, Math.floor(availableHeight))}px` } })],
            }).then(({ x, y }) => {
                if (!live) return
                Object.assign(floating.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' })
                if (!focusPending) return
                focusPending = false
                if (anchor.ownerDocument.activeElement === anchor) (floating.querySelector<HTMLElement>('.theme-preset > input:checked') ?? floating.querySelector<HTMLElement>('.theme-preset > input'))?.focus()
            })
        }
        const stop = autoUpdate(anchor, floating, update)
        return () => { live = false; stop() }
    }, [open])

    return <>
        <button ref={trigger} id={id} type="button" className="page-select-trigger theme-color-trigger" popoverTarget={popoverId} aria-haspopup="dialog"
            aria-label={t.t('appearance.themeColor.current', { value: current })} aria-describedby={describedBy} disabled={disabled}
            data-accent={accentColor ?? 'default'} data-tint={backgroundTint ?? 'auto'}>
            <span className="color-dot" style={twoColors(accentColor ?? 'var(--accent)', tint)} aria-hidden="true" />
            <span className="page-select-value appearance-color-value">{current}</span>
            <span className="page-select-arrow"><ChevronDownIcon /></span>
        </button>
        <div ref={popover} id={popoverId} popover="auto" className="theme-color-popover" role="dialog" aria-label={t.t('appearance.themeColor')}
            onBeforeToggle={event => { if (event.newState === 'open') event.currentTarget.style.visibility = 'hidden' }}
            // Coalesced close-then-open toggle events deliver `open` without an intervening `closed`, so each open needs a fresh session id to re-run positioning and focus.
            onToggle={event => setOpen(event.newState === 'open' ? ++openSession.current : 0)}
            onBlur={event => {
                const next = event.relatedTarget
                if (next && next !== trigger.current && !event.currentTarget.contains(next)) close()
            }}>
            <div className="theme-presets" role="radiogroup" aria-label={t.t('appearance.themeColor.presets')}>
                {THEME_PRESETS.map(item => {
                    const name = t.t(`appearance.themeColor.preset.${item.id}`)
                    return <label key={item.id} className="theme-preset" title={name} style={{ ...twoColors(item.accent ?? DEFAULT_ACCENT_COLORS.light.accent, item.tint), '--ring': item.accent ?? 'var(--accent)' } as CSSProperties}>
                        <input type="radio" name="theme-preset" value={item.id} aria-label={name} checked={item === preset} disabled={disabled} onChange={() => change(item.accent, undefined)} />
                        <CheckIcon />
                    </label>
                })}
            </div>
            <SegmentedControl name="theme-color-part" label={t.t('appearance.themeColor.part')} value={part} disabled={disabled} onChange={setPart} options={[
                { value: 'accent', label: t.t('appearance.accentColor'), icon: <span className="color-dot" style={{ background: accentColor ?? 'var(--accent)' }} aria-hidden="true" /> },
                { value: 'tint', label: t.t('appearance.backgroundTint'), icon: <span className="color-dot" style={{ background: tint }} aria-hidden="true" /> },
            ]} />
            <ColorPicker key={part} disabled={disabled} value={part === 'accent' ? accentColor ?? DEFAULT_ACCENT_COLORS.light.accent : tint}
                onChange={color => { if (part === 'accent') change(color, backgroundTint); else change(accentColor, color) }}
                labels={{
                    area: t.t('colorPicker.area'), areaValue: (saturation, brightness) => t.t('colorPicker.areaValue', { saturation, brightness }),
                    hue: t.t('colorPicker.hue'), code: t.t('colorPicker.code'), screen: t.t('colorPicker.screen'),
                }} />
            <div className="theme-samples">
                {(['light', 'dark'] as const).map(theme => {
                    const Icon = SAMPLES[theme], { accent, onAccent } = palette[theme]
                    return <div key={theme} className="theme-sample" data-sample={theme} role="img" aria-label={t.t(`appearance.themeColor.sample.${theme}`)}
                        style={{ '--sample-accent': accent, '--sample-on-accent': onAccent, '--sample-tint': readableTint(theme, tint, accentColor) } as CSSProperties}>
                        <Icon /><span>{t.t('appearance.themeColor.sample')}</span>
                    </div>
                })}
            </div>
            <div className="theme-color-note">
                <p className="hint">{t.t(part === 'accent' ? 'appearance.accentColor.hint' : backgroundTint === undefined ? 'appearance.backgroundTint.auto' : 'appearance.backgroundTint.hint')}</p>
                {part === 'tint' && backgroundTint !== undefined ? <button type="button" className="accent small" disabled={disabled} onClick={() => change(accentColor, undefined)}>{t.t('appearance.backgroundTint.match')}</button> : null}
            </div>
        </div>
    </>
}
