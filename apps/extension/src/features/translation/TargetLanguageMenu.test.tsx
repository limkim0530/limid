import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Locale } from '@limid/contracts'
import { LocaleProvider } from '../../i18n/react'
import { TargetLanguageMenu } from './TargetLanguageMenu'

let root: Root, element: HTMLDivElement
const choose = vi.fn<(language: string) => void>()

function Harness({ choice, target }: { choice: string; target: string }) {
    const [open, setOpen] = useState(false)
    const trigger = useRef<HTMLButtonElement>(null)
    return <><TargetLanguageMenu trigger={trigger} open={open} disabled={false} choice={choice} target={target} pair={{ first: 'zh-Hans', second: 'en' }} onOpen={setOpen} onChoose={choose} /><button id="outside" /></>
}
const render = (locale: Locale, choice: string, target = choice) => act(async () => root.render(<LocaleProvider locale={locale}><Harness choice={choice} target={target} /></LocaleProvider>))
const trigger = () => element.querySelector<HTMLButtonElement>('.ai-card__target')!
const menu = () => element.querySelector<HTMLElement>('.ai-card__menu')
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.value
const press = async (key: string, at = 0, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    Object.defineProperty(event, 'timeStamp', { value: at })
    await act(async () => { document.activeElement!.dispatchEvent(event) })
    return event
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    choose.mockClear()
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })

it('shows the actual target, marks the choice and lists the pair before the other languages', async () => {
    await render('zh-CN', 'auto', 'en')
    expect(trigger().textContent).toBe('英语')
    expect(trigger().title).toBe('目标语言 · 英语')
    await act(async () => trigger().click())
    const items = [...menu()!.querySelectorAll<HTMLElement>('button')].map(item => item.dataset.value)
    expect(items.slice(0, 4)).toEqual(['auto', 'zh-Hans', 'en', 'en-US'])
    expect(new Set(items).size).toBe(items.length)
    expect([...menu()!.querySelectorAll('[aria-current=true]')].map(item => item.textContent)).toEqual(['自动互译'])
    expect(focused()).toBe('auto')
    await act(async () => menu()!.querySelector<HTMLButtonElement>('[data-value=auto]')!.click())
    expect(choose).not.toHaveBeenCalled()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger())
})

it('moves with the arrow keys and finds a language by typing its English name or code', async () => {
    await render('zh-CN', 'zh-Hans')
    await act(async () => trigger().click())
    expect(focused()).toBe('zh-Hans')
    await press('ArrowDown'); expect(focused()).toBe('en')
    await press('ArrowUp'); await press('ArrowUp'); await press('ArrowUp'); expect(focused()).toBe('auto')
    await press('End'); expect(focused()).toBe('eo')
    await press('Home'); expect(focused()).toBe('auto')
    await press('j', 1000); expect(focused()).toBe('ja')
    await press('k', 3000); await press('o', 3200); expect(focused()).toBe('ko')
    // After a pause the letters start over, and an unknown name leaves the focus where it is.
    await press('g', 5000); expect(focused()).toBe('de')
    await press('q', 5100); expect(focused()).toBe('de')
    expect((await press('c', 9000, { ctrlKey: true })).defaultPrevented).toBe(false)
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(choose).toHaveBeenCalledExactlyOnceWith('de')
})

it('closes on Escape, on a press outside and when the focus leaves', async () => {
    await render('en', 'ja')
    await act(async () => trigger().click())
    const escape = await press('Escape')
    expect(escape.defaultPrevented).toBe(true)
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    await act(async () => trigger().click())
    await act(async () => { element.querySelector('#outside')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true })) })
    expect(menu()).toBeNull()
    await act(async () => trigger().click())
    await act(async () => element.querySelector<HTMLButtonElement>('#outside')!.focus())
    expect(menu()).toBeNull()
    expect(choose).not.toHaveBeenCalled()
})
