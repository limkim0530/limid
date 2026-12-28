import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FilePicker, type FilePickerProps } from './FilePicker'

let root: Root, element: HTMLDivElement
const selected = vi.fn()
const props: FilePickerProps = {
    chooseLabel: 'Choose backup file', rechooseLabel: 'Choose another file', emptyLabel: 'No backup file selected',
    busyLabel: 'Reading backup…', failed: false, busy: false, disabled: false, canStart: () => true, onFile: selected,
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    selected.mockReset(); element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks() })
const button = () => element.querySelector<HTMLButtonElement>('button')!
const input = () => element.querySelector<HTMLInputElement>('input')!
const file = new File(['{}'], '备份 v:1.json', { type: 'application/json' })
async function render(patch: Partial<FilePickerProps> = {}, locked = false) {
    await act(async () => root.render(<fieldset disabled={locked}><FilePicker {...props} {...patch} /></fieldset>))
}
async function deliver(files: File[]) {
    await act(async () => {
        Object.defineProperty(input(), 'files', { configurable: true, value: files })
        input().dispatchEvent(new Event('change', { bubbles: true }))
    })
}
describe('FilePicker native chooser and acceptance', () => {
    it('opens synchronously from the button and keeps only the application empty label', async () => {
        await render()
        const native = vi.spyOn(input(), 'click')
        await act(async () => { button().click(); expect(native).toHaveBeenCalledTimes(1) })
        expect(input().hidden).toBe(true); expect(input().accept).toBe('.json,application/json')
        expect(element.textContent).toBe('Choose backup fileNo backup file selected')
        await deliver([file]); expect(selected).toHaveBeenCalledExactlyOnceWith(file); expect(input().value).toBe('')
    })
    it('preserves an existing filename when the chooser is canceled', async () => {
        await render({ fileName: file.name })
        await act(async () => button().click()); await deliver([])
        expect(selected).not.toHaveBeenCalled()
        expect(element.querySelector('.file-picker-name')!.getAttribute('title')).toBe(file.name)
        expect(button().textContent).toBe('Choose another file')
    })
    it('accepts the identical file again after resetting the native input', async () => {
        await render()
        await act(async () => button().click()); await deliver([file])
        await render({ fileName: file.name })
        await act(async () => button().click()); await deliver([file])
        expect(selected).toHaveBeenCalledTimes(2); expect(selected.mock.calls.every(call => call[0] === file)).toBe(true)
        expect(input().value).toBe('')
    })
    it.each(['busy', 'disabled', 'fieldset', 'scope', 'departure'] as const)('rejects a chooser result after %s invalidation', async kind => {
        let current = true
        const owner = {}
        await render({ scope: [owner, 'data'], canStart: () => current })
        await act(async () => button().click())
        if (kind === 'departure') current = false
        else await render(kind === 'scope' ? { scope: [{}, 'data'] } : { scope: [owner, 'data'], busy: kind === 'busy', disabled: kind === 'disabled' }, kind === 'fieldset')
        await deliver([file])
        expect(selected).not.toHaveBeenCalled(); expect(input().value).toBe('')
    })
    it('shows the reading and failure states without an old successful filename', async () => {
        await render({ busy: true })
        expect(button().textContent).toBe('Reading backup…'); expect(button().disabled).toBe(true)
        expect(element.querySelector('.file-picker-name')).toBeNull()
        await render({ failed: true })
        expect(button().textContent).toBe('Choose another file'); expect(element.querySelector('.file-picker-name')).toBeNull()
    })
})
