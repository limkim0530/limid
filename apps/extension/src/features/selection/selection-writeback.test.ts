import { MAX_HISTORY_RESULT_LENGTH } from '@limid/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNativeEditing } from '../../test-utils/native-editing'
import type { TextControl } from './selection-snapshot'
import { createSelectionWriteback, EDITOR_WRITE_SETTLE_MS, SELECTION_WRITEBACK_LIMIT, type SelectionWriteback } from './selection-writeback'

const HOST = 'limid-quick-ui'
const options = { ownHostTagNames: [HOST], isAllowed: () => true }
const writers: SelectionWriteback[] = []

function writer(overrides: Partial<typeof options> = {}): SelectionWriteback {
    const created = createSelectionWriteback({ ...options, ...overrides })
    writers.push(created)
    return created
}

function field(tag: 'textarea' | 'input' = 'textarea', value = 'Before hello after'): TextControl {
    const control = document.createElement(tag)
    control.value = value
    document.body.append(control)
    return control
}

function select(control: TextControl, start: number, end: number): void {
    control.focus()
    control.setSelectionRange(start, end)
}

/** A focusable button inside the extension's own shadow host, like the Quick card. */
function cardButton(): HTMLButtonElement {
    const host = document.createElement(HOST)
    const button = document.createElement('button')
    host.attachShadow({ mode: 'open' }).append(button)
    document.body.append(host)
    return button
}

function editor(html = '<p>Before <strong>Good morning</strong> after</p>'): HTMLDivElement {
    const element = document.createElement('div')
    element.setAttribute('contenteditable', 'true')
    element.tabIndex = 0
    element.innerHTML = html
    document.body.append(element)
    return element
}

function selectNodes(start: Node, startOffset: number, end: Node, endOffset: number): void {
    const range = document.createRange()
    range.setStart(start, startOffset)
    range.setEnd(end, endOffset)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
}

beforeEach(() => {
    // The writer defers a focus check and bounds an editor's paste handling with real product timers.
    vi.useFakeTimers()
    mockNativeEditing(document)
})

afterEach(() => {
    for (const created of writers.splice(0)) created.revoke()
    document.getSelection()?.removeAllRanges()
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('live caret writeback', () => {
    it('follows the focused field and replaces its live selection, keeping the surrounding spaces, through one native edit', async () => {
        const control = field()
        const writeback = writer()
        expect(writeback.available()).toBe(false)
        select(control, 6, 13)
        expect(writeback.available()).toBe(true)
        const inputs: (string | null)[] = []
        control.addEventListener('input', event => { inputs.push((event as InputEvent).data) })
        expect(await writeback.replace('**世界🌍**\r\n')).toEqual({ ok: true })
        expect(control.value).toBe('Before **世界🌍** after')
        expect(control.selectionStart).toBe('Before **世界🌍**'.length)
        expect(control.selectionEnd).toBe(control.selectionStart)
        expect(document.activeElement).toBe(control)
        expect(inputs).toEqual(['**世界🌍**'])
        expect(SELECTION_WRITEBACK_LIMIT).toBe(MAX_HISTORY_RESULT_LENGTH)
    })

    it('inserts at a collapsed caret, keeping line breaks in a text area and joining lines for a single-line input', async () => {
        const area = field('textarea', 'AB')
        const writeback = writer()
        select(area, 1, 1)
        expect(await writeback.replace('x\r\ny')).toEqual({ ok: true })
        expect(area.value).toBe('Ax\nyB')
        const input = field('input', 'AB')
        select(input, 1, 1)
        expect(await writeback.replace('one \n\n two')).toEqual({ ok: true })
        expect(input.value).toBe('Aone twoB')
        expect(area.value).toBe('Ax\nyB')
    })

    it.each(['text', 'search', 'url', 'tel'])('writes into %s inputs', async (type) => {
        const control = field('input')
        ;(control as HTMLInputElement).type = type
        const writeback = writer()
        select(control, 7, 12)
        expect(await writeback.replace('world')).toEqual({ ok: true })
        expect(control.value).toBe('Before world after')
    })

    it('keeps the page caret while focus is in its own card, and drops it when focus moves to other page content', async () => {
        const control = field()
        select(control, 7, 12)
        const writeback = writer()
        cardButton().focus()
        expect(document.activeElement?.localName).toBe(HOST)
        expect(writeback.available()).toBe(true)
        expect(await writeback.replace('world')).toEqual({ ok: true })
        expect(control.value).toBe('Before world after')
        expect(document.activeElement).toBe(control)
        const outside = document.createElement('button')
        document.body.append(outside)
        outside.focus()
        expect(writeback.available()).toBe(false)
        expect(await writeback.replace('again')).toEqual({ ok: false, reason: 'unavailable' })
        expect(control.value).toBe('Before world after')
    })

    it('keeps the caret through a window blur or a press on the card, but not through focus lost to plain page text', async () => {
        const control = field()
        select(control, 7, 12)
        const writeback = writer()
        const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
        control.blur()
        await vi.advanceTimersByTimeAsync(0)
        expect(writeback.available()).toBe(true)
        hasFocus.mockReturnValue(true)
        control.focus()
        cardButton().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }))
        control.blur()
        await vi.advanceTimersByTimeAsync(0)
        expect(writeback.available()).toBe(true)
        control.focus()
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }))
        control.blur()
        expect(writeback.available()).toBe(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(writeback.available()).toBe(false)
    })

    it('keeps the caret when a focused card control disappears, until the user presses the page', async () => {
        const control = field()
        select(control, 7, 12)
        const writeback = writer()
        vi.spyOn(document, 'hasFocus').mockReturnValue(true)
        const button = cardButton()
        button.focus()
        // Chrome moves focus to <body> when the focused element is hidden or removed.
        button.remove()
        expect([document.body, null]).toContain(document.activeElement)
        document.dispatchEvent(new FocusEvent('focusout'))
        await vi.advanceTimersByTimeAsync(0)
        expect(writeback.available()).toBe(true)
        expect(await writeback.replace('world')).toEqual({ ok: true })
        expect(control.value).toBe('Before world after')
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }))
        control.blur()
        await vi.advanceTimersByTimeAsync(0)
        expect(writeback.available()).toBe(false)
    })

    it('notifies subscribers only when availability changes, and never after revoke', () => {
        const writeback = writer()
        const listener = vi.fn()
        writeback.subscribe(listener)
        const first = field(), second = field('input')
        select(first, 0, 6)
        expect(listener).toHaveBeenCalledTimes(1)
        select(second, 0, 6)
        expect(listener).toHaveBeenCalledTimes(1)
        writeback.revoke()
        expect(listener).toHaveBeenCalledTimes(2)
        expect(writeback.available()).toBe(false)
        first.focus()
        expect(listener).toHaveBeenCalledTimes(2)
    })

    it.each(['readonly', 'disabled', 'fieldset', 'ignored', 'password', 'policy', 'revoked', 'removed'])('does not write into a field that is %s', async (kind) => {
        const control = field('input')
        let allowed = true
        const writeback = writer({ isAllowed: () => allowed })
        select(control, 7, 12)
        if (kind === 'readonly') control.readOnly = true
        if (kind === 'disabled') control.disabled = true
        if (kind === 'fieldset') {
            const fieldset = document.createElement('fieldset')
            fieldset.disabled = true
            control.before(fieldset)
            fieldset.append(control)
        }
        if (kind === 'ignored') control.setAttribute('data-limid-ignore', '')
        if (kind === 'password') (control as HTMLInputElement).type = 'password'
        if (kind === 'policy') allowed = false
        if (kind === 'revoked') writeback.revoke()
        if (kind === 'removed') control.replaceWith(control.cloneNode(true))
        expect(writeback.available()).toBe(false)
        expect(await writeback.replace('world')).toEqual({ ok: false, reason: 'unavailable' })
        expect(control.value).toBe('Before hello after')
    })

    it('ignores fields inside its own card or an ignored region', () => {
        const writeback = writer()
        const host = document.createElement(HOST)
        const inner = document.createElement('textarea')
        host.attachShadow({ mode: 'open' }).append(inner)
        document.body.append(host)
        select(inner, 0, 0)
        expect(writeback.available()).toBe(false)
        const ignored = document.createElement('div')
        ignored.setAttribute('data-limid-ignore', '')
        const control = document.createElement('textarea')
        ignored.append(control)
        document.body.append(ignored)
        select(control, 0, 0)
        expect(writeback.available()).toBe(false)
    })

    it('refuses overflow, empty or oversized results without mutation', async () => {
        const control = field('input')
        select(control, 7, 12)
        const writeback = writer()
        const input = vi.fn()
        control.addEventListener('input', input)
        control.maxLength = control.value.length
        expect(await writeback.replace('longer result')).toEqual({ ok: false, reason: 'too-long' })
        for (const text of ['', ' \n ', 'x'.repeat(SELECTION_WRITEBACK_LIMIT + 1)]) {
            expect(await writeback.replace(text)).toEqual({ ok: false, reason: 'invalid-result' })
        }
        expect(control.value).toBe('Before hello after')
        expect(input).not.toHaveBeenCalled()
        expect(await writeback.replace('world')).toEqual({ ok: true })
    })

    it('falls back to setRangeText without native editing, and reports a page that undoes the write', async () => {
        const control = field()
        select(control, 7, 12)
        const writeback = writer()
        Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false })
        const inputs = vi.fn()
        control.addEventListener('input', inputs)
        expect(await writeback.replace('world')).toEqual({ ok: true })
        expect(control.value).toBe('Before world after')
        expect(inputs).toHaveBeenCalledTimes(1)
        mockNativeEditing(document)
        control.setSelectionRange(7, 12)
        control.addEventListener('input', () => { control.value = 'Before world after' })
        expect(await writeback.replace('again')).toEqual({ ok: false, reason: 'rejected' })
        expect(control.value).toBe('Before world after')
    })

    it('replaces a contenteditable selection that crosses formatting, keeping the spaces at its ends', async () => {
        const element = editor()
        const writeback = writer()
        element.focus()
        const plain = element.querySelector('p')!.firstChild!, bold = element.querySelector('strong')!.firstChild!
        selectNodes(plain, 6, bold, 8)
        expect(writeback.available()).toBe(true)
        // Dropping the leading space moves the selection; the write waits until the editor could see that.
        const pending = writeback.replace('X')
        document.dispatchEvent(new Event('selectionchange'))
        expect(await pending).toEqual({ ok: true })
        expect(element.innerHTML).toBe('<p>Before X<strong>ning</strong> after</p>')
    })

    it('restores the editor caret after the card took the selection, once the editor has seen the change', async () => {
        const element = editor()
        const writeback = writer()
        element.focus()
        const bold = element.querySelector('strong')!.firstChild!
        selectNodes(bold, 0, bold, 4)
        const button = cardButton()
        button.focus()
        selectNodes(document.body, 0, document.body, 0)
        expect(writeback.available()).toBe(true)
        let settled = false
        const pending = writeback.replace('Hi').then(result => { settled = true; return result })
        await Promise.resolve()
        expect(settled).toBe(false)
        expect(element.innerHTML).toBe('<p>Before <strong>Good morning</strong> after</p>')
        document.dispatchEvent(new Event('selectionchange'))
        expect(await pending).toEqual({ ok: true })
        expect(element.innerHTML).toBe('<p>Before <strong>Hi morning</strong> after</p>')
    })

    describe('multi-line results in rich editors', () => {
        beforeEach(() => {
            vi.stubGlobal('DataTransfer', class { private readonly data = new Map<string, string>(); setData(type: string, value: string) { this.data.set(type, value) } getData(type: string) { return this.data.get(type) ?? '' } })
            vi.stubGlobal('ClipboardEvent', class extends Event { readonly clipboardData: unknown; constructor(type: string, init: EventInit & { clipboardData?: unknown }) { super(type, init); this.clipboardData = init.clipboardData } })
        })

        it('hands a plain-text paste to an editor that takes it, without typing it again', async () => {
            const element = editor('<p>Good morning</p>')
            const writeback = writer()
            element.focus()
            const text = element.querySelector('p')!.firstChild!
            selectNodes(text, 0, text, 4)
            const execCommand = vi.spyOn(document, 'execCommand')
            element.addEventListener('paste', (event) => {
                event.preventDefault()
                const pasted = (event as unknown as { clipboardData: DataTransfer }).clipboardData.getData('text/plain')
                element.innerHTML = pasted.split('\n').map(line => '<p>' + line + '</p>').join('')
            })
            expect(await writeback.replace('Line one\nLine two')).toEqual({ ok: true })
            expect(element.innerHTML).toBe('<p>Line one</p><p>Line two</p>')
            expect(execCommand).not.toHaveBeenCalled()
        })

        it('types into a region that leaves the paste alone', async () => {
            const element = editor('<p>Good morning</p>')
            const writeback = writer()
            element.focus()
            const text = element.querySelector('p')!.firstChild!
            selectNodes(text, 0, text, 4)
            expect(await writeback.replace('A\nB')).toEqual({ ok: true })
            expect(element.textContent).toBe('A\nB morning')
        })

        it('reports an editor that took the paste but changed nothing once the settle time has passed', async () => {
            const element = editor('<p>Good morning</p>')
            const writeback = writer()
            element.focus()
            const text = element.querySelector('p')!.firstChild!
            selectNodes(text, 0, text, 4)
            element.addEventListener('paste', (event) => { event.preventDefault() })
            let result: unknown
            void writeback.replace('A\nB').then(value => { result = value })
            await vi.advanceTimersByTimeAsync(EDITOR_WRITE_SETTLE_MS - 1)
            expect(result).toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            expect(result).toEqual({ ok: false, reason: 'rejected' })
            expect(element.innerHTML).toBe('<p>Good morning</p>')
        })
    })
})
