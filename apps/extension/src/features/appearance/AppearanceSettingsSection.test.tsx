import { readPageControlChoices, choosePageControl } from '../../test-utils/page-controls'
import type { AppearanceSettings } from '@limid/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { optionsMessages } from '../../i18n/messages/options'
import { AppearanceSettingsSection } from './AppearanceSettingsSection'

const APPEARANCE_HINT = optionsMessages.en['appearance.hint']

let root: Root
let element: HTMLDivElement
let changes: AppearanceSettings[]

function Harness({ initial, locale = 'en' }: { initial: AppearanceSettings; locale?: 'en' | 'zh-CN' }) {
    const [value, setValue] = useState(initial)
    return <LocaleProvider locale={locale}><AppearanceSettingsSection value={value} onChange={(next) => { setValue(next); changes.push(next) }} /></LocaleProvider>
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    changes = []
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

const radios = (): HTMLInputElement[] => Array.from(element.querySelectorAll<HTMLInputElement>('input[type="radio"][name="theme"]'))
const checked = (): string | undefined => radios().find((radio) => radio.checked)?.value

describe('AppearanceSettingsSection', () => {
    it('offers system, light and dark with the stored value checked', async () => {
        await act(async () => { root.render(<Harness initial={{ theme: 'dark', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }} />) })
        expect(radios().map((radio) => radio.value)).toEqual(['system', 'light', 'dark'])
        expect(checked()).toBe('dark')
        expect(element.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Theme')
        expect(element.textContent).toContain(APPEARANCE_HINT)
        expect(element.textContent).toContain(optionsMessages.en['appearance.system'])
        expect(element.querySelector('#settings-theme-color')?.getAttribute('aria-label')).toBe('Theme color: Default')
    })

    it('reports the chosen theme and keeps the rest of the appearance settings', async () => {
        await act(async () => { root.render(<Harness initial={{ theme: 'system', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null }} />) })
        const light = radios().find((radio) => radio.value === 'light')
        if (!light) throw new Error('light radio missing')
        await act(async () => { light.click() })
        expect(checked()).toBe('light')
        expect(changes).toEqual([{ theme: 'light', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null }])
    })

    it('keeps a chosen background tint while another value changes', async () => {
        await act(async () => { root.render(<Harness initial={{ theme: 'system', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, backgroundTint: '#f9a8d4' }} />) })
        await act(async () => { radios().find((radio) => radio.value === 'dark')!.click() })
        expect(changes).toEqual([{ theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, backgroundTint: '#f9a8d4' }])
    })

    it('offers the interface language with option labels in their own language, and renders in the context locale', async () => {
        await act(async () => { root.render(<Harness initial={{ theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }} locale="zh-CN" />) })
        const select = element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="界面语言"]')
        if (!select) throw new Error('language select missing')
        expect(readPageControlChoices(select).map(option => [option.value, option.label])).toEqual([['auto', '跟随浏览器'], ['en', 'English'], ['zh-CN', '简体中文']])
        expect(element.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('主题')
        expect(element.textContent).toContain(optionsMessages['zh-CN']['appearance.system'])
        await act(async () => {
            choosePageControl(select, 'en')
        })
        expect(changes).toEqual([{ theme: 'system', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null }])
    })

    it('changes the card opacity and stores nothing for the default', async () => {
        const initial: AppearanceSettings = { theme: 'dark', language: 'en', fontSize: 'large', density: 'compact', accentColor: '#aa00ff', backgroundTint: '#33aa55' }
        await act(async () => { root.render(<Harness initial={initial} />) })
        const slider = element.querySelector<HTMLInputElement>('#settings-card-opacity')!
        const move = (value: string) => act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, value)
            slider.dispatchEvent(new Event('input', { bubbles: true }))
        })
        expect([slider.min, slider.value, slider.max, slider.getAttribute('aria-valuetext')]).toEqual(['70', '88', '100', '88%'])
        await move('70')
        expect(changes.at(-1)).toEqual({ ...initial, cardOpacity: 70 })
        expect(element.querySelector('output')?.textContent).toBe('70%')
        await move('88')
        expect(changes.at(-1)).toEqual(initial)
        expect('cardOpacity' in changes.at(-1)!).toBe(false)
    })
})
