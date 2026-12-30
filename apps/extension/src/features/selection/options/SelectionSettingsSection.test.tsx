import { defaultQuickCardSettings, type QuickCardSettings, type SelectionSettings } from '@limid/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocaleProvider } from '../../../i18n/react'
import { optionsMessages } from '../../../i18n/messages/options'
import { SelectionSettingsSection } from './SelectionSettingsSection'
import { changeNativeOptionsChoice, nativeOptionsControl } from '../../../test-utils/options-navigation'

let root: Root
let element: HTMLDivElement
let changes: SelectionSettings[]
let cardChanges: QuickCardSettings[]
let menuChanges: boolean[]

function Harness({ initial, card: initialCard = defaultQuickCardSettings(), locale = 'en' }: { initial: SelectionSettings; card?: QuickCardSettings; locale?: 'en' | 'zh-CN' }) {
    const [value, setValue] = useState(initial)
    const [card, setCard] = useState(initialCard)
    const [contextMenu, setContextMenu] = useState(true)
    return <LocaleProvider locale={locale}><SelectionSettingsSection value={value} card={card} contextMenu={contextMenu} onContextMenuChange={(shown) => { setContextMenu(shown); menuChanges.push(shown) }} onChange={(next) => { setValue(next); changes.push(next) }} onCardChange={(next) => { setCard(next); cardChanges.push(next) }} /></LocaleProvider>
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    changes = []
    cardChanges = []
    menuChanges = []
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

const checkbox = (label: string): HTMLInputElement => {
    const found = nativeOptionsControl(element, label) as HTMLInputElement | undefined
    if (!found) throw new Error(`checkbox ${label} missing`)
    return found
}
const select = (label: string): HTMLInputElement => {
    const found = nativeOptionsControl(element, label) as HTMLInputElement | undefined
    if (!found) throw new Error(`radio group ${label} missing`)
    return found
}
async function choose(target: HTMLInputElement, value: string): Promise<void> {
    await act(async () => { changeNativeOptionsChoice(target, value) })
}

describe('SelectionSettingsSection', () => {
    it('renders the Selection and card heading, both switches with the stored values and their hints', async () => {
        await act(async () => { root.render(<Harness initial={{ inputControls: true, autoOpen: false }} />) })
        const section = element.querySelector('section[aria-labelledby="selection-heading"]')
        expect(section?.querySelector('#selection-heading')?.textContent).toBe('Selection and card')
        expect(checkbox(optionsMessages.en['selection.inputControls']).checked).toBe(true)
        expect(checkbox(optionsMessages.en['selection.autoOpen']).checked).toBe(false)
        expect(section?.textContent).toContain('Password fields are never read.')
        // The limit in the explanation is the one the kernel applies, formatted for the interface language.
        expect(section?.textContent).toContain('up to 2,000 characters')
        expect(section?.textContent).toContain('Each selection sends a request.')
    })

    it('reports each switch both ways without touching the other', async () => {
        await act(async () => { root.render(<Harness initial={{ inputControls: true, autoOpen: false }} />) })
        await act(async () => { checkbox(optionsMessages.en['selection.inputControls']).click() })
        await act(async () => { checkbox(optionsMessages.en['selection.autoOpen']).click() })
        await act(async () => { checkbox(optionsMessages.en['selection.inputControls']).click() })
        expect(changes).toEqual([{ inputControls: false, autoOpen: false }, { inputControls: false, autoOpen: true }, { inputControls: true, autoOpen: true }])
        expect(cardChanges).toEqual([])
    })

    it('reports the context menu switch both ways and names the other ways to translate', async () => {
        await act(async () => { root.render(<Harness initial={{ inputControls: true, autoOpen: false }} />) })
        expect(checkbox('Show Limid in the context menu').checked).toBe(true)
        expect(element.textContent).toContain('When off, use the selection button, the side panel or the keyboard shortcuts.')
        await act(async () => { checkbox('Show Limid in the context menu').click() })
        expect(checkbox('Show Limid in the context menu').checked).toBe(false)
        await act(async () => { checkbox('Show Limid in the context menu').click() })
        expect(menuChanges).toEqual([false, true])
        expect([changes, cardChanges]).toEqual([[], []])
    })

    it('edits the card style, the initial pin state and the position', async () => {
        await act(async () => { root.render(<Harness initial={{ inputControls: true, autoOpen: false }} />) })
        expect(checkbox('Simple mode').checked).toBe(false)
        expect(element.querySelector('label[for="selection-simple-mode"]')?.textContent).toBe('Simple mode')
        expect(select('Card position').value).toBe('selection')
        expect(element.textContent).toContain("Drag a card's title bar to move it.")
        await act(async () => { checkbox('Simple mode').click() })
        await act(async () => { checkbox(optionsMessages.en['selection.startPinned']).click() })
        await choose(select('Card position'), 'remembered')
        expect(cardChanges).toEqual([
            { layout: 'compact', startPinned: false, placement: 'selection' },
            { layout: 'compact', startPinned: true, placement: 'selection' },
            { layout: 'compact', startPinned: true, placement: 'remembered' },
        ])
        expect(changes).toEqual([])
    })

    it('renders in the context locale', async () => {
        await act(async () => { root.render(<Harness initial={{ inputControls: false, autoOpen: true }} card={{ layout: 'compact', startPinned: true, placement: 'remembered' }} locale="zh-CN" />) })
        expect(element.querySelector('#selection-heading')?.textContent).toBe('划词与卡片')
        expect(checkbox('同时检测输入框与文本域内的选区').checked).toBe(false)
        expect(checkbox('选中文字后直接翻译（不显示浮标）').checked).toBe(true)
        expect(checkbox('新卡片默认固定').checked).toBe(true)
        expect(checkbox('简洁模式').checked).toBe(true)
        await act(async () => { checkbox('简洁模式').click() })
        expect(checkbox('简洁模式').checked).toBe(false)
        expect(cardChanges).toEqual([{ layout: 'standard', startPinned: true, placement: 'remembered' }])
        expect(select('卡片位置').value).toBe('remembered')
        expect(element.textContent).toContain('密码框永远不会被读取。')
        expect(element.textContent).toContain('最多2,000字符')
    })
})
