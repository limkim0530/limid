import { readPageControlChoices, readPageControlOptions, choosePageControl } from '../../test-utils/page-controls'
import { defaultSitesSettings, MAX_SITE_RULES, type SitesSettings } from '@limid/contracts'
import { act, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { optionsMessages } from '../../i18n/messages/options'
import { SiteRulesSection } from './SiteRulesSection'

const SITE_RULE_HINT = optionsMessages.en['sites.invalid']

let root: Root
let element: HTMLDivElement
let changes: SitesSettings[]

/** Holds the draft like the Options page does, so the section sees its own edits. */
function Harness({ initial, providers = [] }: { initial: SitesSettings; providers?: ComponentProps<typeof SiteRulesSection>['providers'] }) {
    const [value, setValue] = useState(initial)
    return <SiteRulesSection value={value} providers={providers} onChange={(next) => { setValue(next); changes.push(next) }} />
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

async function render(initial: Partial<SitesSettings> = {}): Promise<void> {
    await act(async () => { root.render(<Harness initial={{ ...defaultSitesSettings(), ...initial }} />) })
}

const input = (): HTMLInputElement => {
    const found = element.querySelector<HTMLInputElement>('input[aria-label="Site to exclude"]')
    if (!found) throw new Error('input missing')
    return found
}
const button = (label: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((candidate) => candidate.textContent === label || candidate.getAttribute('aria-label') === label)
    if (!found) throw new Error(`button ${label} missing`)
    return found
}
const listed = (): string[] => Array.from(element.querySelectorAll('.site-list code')).map((item) => item.textContent ?? '')
const alertText = (): string | undefined => element.querySelector('[role="alert"]')?.textContent ?? undefined
const statusText = (): string | undefined => element.querySelector('[role="status"]')?.textContent ?? undefined

async function type(text: string): Promise<void> {
    await act(async () => {
        // React tracks the input's value; going through the prototype setter makes the 'input' event count as a change.
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(input(), text)
        input().dispatchEvent(new Event('input', { bubbles: true }))
    })
}
async function click(target: HTMLButtonElement): Promise<void> {
    await act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
async function pressEnter(init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
    await act(async () => { input().dispatchEvent(event) })
    return event
}

describe('SiteRulesSection', () => {
    it('leaves the Enter that ends an input method composition to the input method (macOS reports it as Enter)', async () => {
        await render()
        await type('exam ple')
        expect((await pressEnter({ isComposing: true })).defaultPrevented).toBe(false)
        expect(changes).toEqual([])
        expect(alertText()).toBeUndefined()
        await type('example.com')
        await pressEnter()
        expect(listed()).toEqual(['example.com'])
    })
    it('offers exactly four theme choices and deletes only theme when returning to inheritance', async () => {
        const entry = { pattern: 'example.com', targetLanguage: 'ja', actionId: 'translate', inputControls: false, autoOpen: false }
        const sibling = { pattern: 'other.example', theme: 'dark' as const }
        await render({ overrides: [entry, sibling] })
        const field = element.querySelector<HTMLButtonElement>('.site-override button[role="combobox"][aria-label="Card theme"]')!
        expect(field.value).toBe('')
        expect(readPageControlChoices(field).map(option => [option.value, option.label])).toEqual([['', 'Inherit'], ['system', 'System'], ['light', 'Light'], ['dark', 'Dark']])
        for (const value of ['light', 'dark', 'system', '']) {
            await act(async () => { choosePageControl(field, value) })
            expect(changes.at(-1)?.overrides).toEqual([{ ...entry, ...(value ? { theme: value } : {}) }, sibling])
        }
        expect(changes.at(-1)?.overrides[0]).not.toHaveProperty('theme')
        await click(button('Remove preference for example.com'))
        expect(changes.at(-1)?.overrides).toEqual([sibling])
    })
    it('chooses a provider and model as one pair, and keeps showing a deleted choice until it is replaced', async () => {
        const providers = [{ id: 'p1', name: 'First', models: [{ id: 'shared' }, { id: 'only-first' }] }, { id: 'p2', name: 'Second', models: [{ id: 'shared' }] }]
        const entry = { pattern: 'example.com', targetLanguage: 'ja' }, sibling = { pattern: 'other.example', model: { providerId: 'p1', modelId: 'only-first' } }
        const show = async (overrides: SitesSettings['overrides'], available = providers) => {
            await act(async () => { root.render(<Harness key={JSON.stringify([overrides, available.length])} initial={{ ...defaultSitesSettings(), overrides }} providers={available} />) })
            return element.querySelector<HTMLButtonElement>('.site-override button[role="combobox"][aria-label="Provider and model"]')!
        }
        const field = await show([entry, sibling])
        expect(field.value).toBe('')
        expect(readPageControlOptions(field)).toEqual(['Inherit', 'First / shared', 'First / only-first', 'Second / shared'])
        expect(element.querySelector('[role=status].alert')).toBeNull()
        const second = JSON.stringify(['p2', 'shared'])
        await act(async () => { choosePageControl(field, second) })
        expect(changes.at(-1)?.overrides).toEqual([{ ...entry, model: { providerId: 'p2', modelId: 'shared' } }, sibling])
        await act(async () => { choosePageControl(field, '') })
        expect(changes.at(-1)?.overrides).toEqual([entry, sibling])

        const gone = await show([{ ...entry, model: { providerId: 'p2', modelId: 'shared' } }], providers.slice(0, 1))
        expect(gone.textContent).toContain('No longer available: shared')
        const hint = element.querySelector('[role=status].alert')!
        expect(hint.textContent).toBe('Translation is stopped on this site. Choose another model or Inherit.')
        expect(gone.getAttribute('aria-describedby')).toBe(hint.id)
        expect(readPageControlOptions(gone)).toEqual(['Inherit', 'No longer available: shared', 'First / shared', 'First / only-first'])
        await act(async () => { choosePageControl(gone, JSON.stringify(['p1', 'shared'])) })
        expect(changes.at(-1)?.overrides).toEqual([{ ...entry, model: { providerId: 'p1', modelId: 'shared' } }])
        expect(element.querySelector('[role=status].alert')).toBeNull()
    })
    it('creates a new canonical preference in inheritance without copying the global theme', async () => {
        await render()
        const field = element.querySelector<HTMLInputElement>('input[aria-label="Site for preferences"]')!
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'https://example.com/docs')
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click(button('Add site preference'))
        expect(changes.at(-1)?.overrides).toEqual([{ pattern: 'example.com/docs' }])
        expect(element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Card theme"]')?.value).toBe('')
    })
    it('edits mode, pause and the independent allowed list without losing excluded entries', async () => {
        await render({ excluded: ['private.example'] })
        const mode = element.querySelector<HTMLInputElement>('input[name="site-mode"][value="include"]')!
        await act(async () => { mode.click() })
        expect(element.textContent).toContain('selection translation is off on every page')
        await act(async () => { element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
        const allowed = element.querySelector<HTMLInputElement>('input[aria-label="Site to allow"]')!
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(allowed, 'https://例子.测试/docs/*')
            allowed.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click(button('Add allowed site'))
        const latest = changes.at(-1)!
        expect(latest).toMatchObject({ mode: 'include', paused: true, excluded: ['private.example'], included: ['xn--fsqu00a.xn--0zwm56d/docs/*'] })
        expect(element.textContent).toContain('例子.测试/docs/*')
        expect(element.textContent).toContain('xn--fsqu00a.xn--0zwm56d/docs/*')
    })

    it('clears an inherited preference field and removes an entry without losing its siblings', async () => {
        await render({ overrides: [{ pattern: 'example.com', targetLanguage: 'ja', inputControls: false }, { pattern: 'other.example', actionId: 'translate' }] })
        const select = element.querySelector<HTMLButtonElement>('.site-override button[role="combobox"][aria-label="Target language"]')!
        await act(async () => { choosePageControl(select, '') })
        expect(changes.at(-1)?.overrides[0]).toEqual({ pattern: 'example.com', inputControls: false })
        await click(button('Remove preference for example.com'))
        expect(changes.at(-1)?.overrides).toEqual([{ pattern: 'other.example', actionId: 'translate' }])
    })
    it('sets, turns off and clears translate on selection per site without touching the other fields', async () => {
        await render({ overrides: [{ pattern: 'example.com', inputControls: false }] })
        const field = element.querySelector<HTMLButtonElement>('.site-override button[role="combobox"][aria-label="Translate on selection"]')!
        expect(field.value).toBe('')
        expect(readPageControlOptions(field)).toEqual(['Inherit', 'On', 'Off'])
        for (const [value, expected] of [['true', { pattern: 'example.com', inputControls: false, autoOpen: true }], ['false', { pattern: 'example.com', inputControls: false, autoOpen: false }], ['', { pattern: 'example.com', inputControls: false }]] as const) {
            await act(async () => { choosePageControl(field, value) })
            expect(changes.at(-1)?.overrides[0]).toEqual(expected)
        }
    })

    it('adds the normalised host with the button or Enter, clears the input and reports the change', async () => {
        await render()
        expect(element.textContent).toContain('No sites are excluded.')
        expect(button('Add').disabled).toBe(true)
        await type('https://Docs.Example.com/path?q=1')
        expect(button('Add').disabled).toBe(false)
        await click(button('Add'))
        expect(listed()).toEqual(['docs.example.com/path'])
        expect(input().value).toBe('')
        await type('*.Other.example')
        await pressEnter()
        expect(listed()).toEqual(['docs.example.com/path', 'other.example'])
        expect(changes).toEqual([{ ...defaultSitesSettings(), excluded: ['docs.example.com/path'] }, { ...defaultSitesSettings(), excluded: ['docs.example.com/path', 'other.example'] }])
        expect(alertText()).toBeUndefined()
    })

    it('rejects invalid input with the hint and keeps what was typed', async () => {
        await render()
        for (const bad of ['example .com', 'a.*.com', '-bad.com']) {
            await type(bad)
            await click(button('Add'))
            expect(alertText()).toBe(SITE_RULE_HINT)
            expect(input().value).toBe(bad)
        }
        expect(changes).toEqual([])
        expect(listed()).toEqual([])
        // Typing again clears the message.
        await type('example.com')
        expect(alertText()).toBeUndefined()
    })

    it('reports a duplicate, clears the input and does not change the draft', async () => {
        await render({ excluded: ['example.com'] })
        await type('HTTPS://EXAMPLE.COM/')
        await click(button('Add'))
        expect(statusText()).toBe('Already listed.')
        expect(input().value).toBe('')
        expect(listed()).toEqual(['example.com'])
        expect(changes).toEqual([])
    })

    it('removes a rule', async () => {
        await render({ excluded: ['a.example', 'b.example'] })
        await click(button('Remove a.example'))
        expect(listed()).toEqual(['b.example'])
        expect(changes).toEqual([{ ...defaultSitesSettings(), excluded: ['b.example'] }])
    })

    it('disables adding at the limit and explains why', async () => {
        await render({ excluded: Array.from({ length: MAX_SITE_RULES }, (_, index) => `site${index}.example`) })
        expect(input().disabled).toBe(true)
        expect(button('Add').disabled).toBe(true)
        expect(statusText()).toContain(`limit of ${MAX_SITE_RULES} sites`)
        await click(button('Remove site0.example'))
        expect(input().disabled).toBe(false)
        expect(statusText()).toBeUndefined()
    })
})
