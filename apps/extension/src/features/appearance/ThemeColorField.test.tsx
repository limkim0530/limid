import type { AppearanceSettings } from '@limid/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { ThemeColorField } from './ThemeColorField'

const base: AppearanceSettings = { theme: 'system', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null }
let root: Root, element: HTMLDivElement, changes: AppearanceSettings[]
function Harness({ initial }: { initial: AppearanceSettings }) {
    const [value, setValue] = useState(initial)
    return <ThemeColorField id="theme-color" describedBy="hint" value={value} disabled={false} onChange={next => { changes.push(next); setValue(next) }} />
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    changes = []
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })
const render = async (value: Partial<AppearanceSettings> = {}, locale: 'en' | 'zh-CN' = 'en') => { await act(async () => root.render(<LocaleProvider locale={locale}><Harness key={JSON.stringify(value)} initial={{ ...base, ...value }} /></LocaleProvider>)) }
const trigger = () => element.querySelector<HTMLButtonElement>('#theme-color')!
const preset = (id: string) => element.querySelector<HTMLInputElement>(`input[name="theme-preset"][value="${id}"]`)!
const code = () => element.querySelector<HTMLInputElement>('[aria-label="Color code"]')!
const match = () => Array.from(element.querySelectorAll('button')).find(button => button.textContent === 'Match automatically')
const click = async (node: HTMLElement) => { await act(async () => { node.click() }) }
const part = (value: 'accent' | 'tint') => click(element.querySelector<HTMLInputElement>(`input[name="theme-color-part"][value="${value}"]`)!)
async function type(value: string) {
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(code(), value); code().dispatchEvent(new Event('input', { bubbles: true })) })
}

describe('ThemeColorField', () => {
    it.each([
        [{}, 'Default', 'default'],
        [{ accentColor: '#7c3aed' }, 'Violet', 'violet'],
        [{ accentColor: '#ff0505' }, '#FF0505', undefined],
        [{ accentColor: '#7c3aed', backgroundTint: '#bbe67a' }, '#7C3AED', undefined],
        [{ backgroundTint: '#bbe67a' }, 'Custom', undefined],
    ] as const)('names %j as %s', async (value, name, checked) => {
        await render(value)
        expect(trigger().textContent).toBe(name)
        expect(trigger().getAttribute('aria-label')).toBe('Theme color: ' + name)
        expect(element.querySelector<HTMLInputElement>('input[name="theme-preset"]:checked')?.value).toBe(checked)
    })
    it('takes both colors of a preset without storing the matched one', async () => {
        await render({ accentColor: '#ff0505', backgroundTint: '#bbe67a' })
        await click(preset('teal'))
        expect(changes).toEqual([{ ...base, accentColor: '#0f766e' }])
        expect('backgroundTint' in changes[0]!).toBe(false)
        await click(preset('default'))
        expect(changes[1]).toEqual(base)
    })
    it('changes the accent alone and lets a matched tint follow it', async () => {
        await render()
        expect(code().value).toBe('#2563EB')
        await type('#ff0505')
        expect(changes).toEqual([{ ...base, accentColor: '#ff0505' }])
        await part('tint')
        expect(code().value).toBe('#FCC288')
        expect(element.textContent).toContain('Matched to the accent automatically')
        expect(match()).toBeUndefined()
    })
    it('keeps a chosen tint while the accent changes, until it is matched again', async () => {
        await render({ accentColor: '#c81e2e' })
        await part('tint')
        await type('#bbe67a')
        expect(changes.at(-1)).toEqual({ ...base, accentColor: '#c81e2e', backgroundTint: '#bbe67a' })
        await part('accent')
        expect(match()).toBeUndefined()
        await type('#0f766e')
        expect(changes.at(-1)).toEqual({ ...base, accentColor: '#0f766e', backgroundTint: '#bbe67a' })
        await part('tint')
        expect(code().value).toBe('#BBE67A')
        await click(match()!)
        expect(changes.at(-1)).toEqual({ ...base, accentColor: '#0f766e' })
        expect(trigger().textContent).toBe('Teal')
    })
    it('keeps the other appearance settings when a color changes', async () => {
        const others = { theme: 'dark', fontSize: 'large', density: 'compact', cardOpacity: 70 } as const
        await render(others)
        await click(preset('teal'))
        await part('tint')
        await type('#bbe67a')
        await click(match()!)
        expect(changes).toEqual([
            { ...base, ...others, accentColor: '#0f766e' },
            { ...base, ...others, accentColor: '#0f766e', backgroundTint: '#bbe67a' },
            { ...base, ...others, accentColor: '#0f766e' },
        ])
    })
    it('names every control in Chinese too', async () => {
        await render({ accentColor: '#c81e2e' }, 'zh-CN')
        expect(trigger().getAttribute('aria-label')).toBe('主题色：红色')
        expect(Array.from(element.querySelectorAll('input[name="theme-preset"]'), input => input.getAttribute('aria-label'))).toEqual(['默认', '靛蓝', '紫色', '玫红', '红色', '橙色', '绿色', '青色'])
        expect(Array.from(element.querySelectorAll('[role="slider"], input[type="range"], input[type="text"]'), control => control.getAttribute('aria-label'))).toEqual(['饱和度与亮度', '色相', '色值'])
    })
    it('reveals the popover and moves focus into the presets again when open toggles coalesce', async () => {
        await act(async () => root.render(<div className="ui-controls" data-input-modality="keyboard"><LocaleProvider locale="en"><Harness initial={base} /></LocaleProvider></div>))
        const popover = element.querySelector<HTMLDivElement>('.theme-color-popover')!
        // jsdom 31 applies `[popover]:not(:popover-open) { display: none }` without implementing `showPopover()`, which blocks `.focus()`.
        popover.style.display = 'block'
        const fire = (type: 'beforetoggle' | 'toggle', newState: 'open' | 'closed') => {
            const event = new Event(type)
            Object.defineProperty(event, 'newState', { value: newState })
            popover.dispatchEvent(event)
        }
        await act(async () => { trigger().focus(); fire('beforetoggle', 'open'); expect(popover.style.visibility).toBe('hidden'); fire('toggle', 'open') })
        await vi.waitFor(() => {
            expect(popover.style.visibility).toBe('visible')
            expect(document.activeElement).toBe(preset('default'))
        })
        await act(async () => { trigger().focus(); fire('beforetoggle', 'open'); expect(popover.style.visibility).toBe('hidden'); fire('toggle', 'open') })
        await vi.waitFor(() => {
            expect(popover.style.visibility).toBe('visible')
            expect(document.activeElement).toBe(preset('default'))
        })
    })
})
