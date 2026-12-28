import { readPageControlChoices, choosePageControl } from '../../test-utils/page-controls'
import type { ModelCapabilityOverride, RemoteCatalogSnapshot } from '@limid/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { TEST_CATALOG, TEST_PACKAGED_CATALOG } from '../../test-utils/fakes'
import { ModelCapabilityEditor } from './ModelCapabilityEditor'

let root: Root
let element: HTMLDivElement
let changes: (ModelCapabilityOverride | undefined)[]

function Harness({ initial, modelId, protocol = 'openai-chat', locale = 'en', packaged = TEST_PACKAGED_CATALOG, remote }: { initial: ModelCapabilityOverride | undefined; modelId: string; protocol?: 'openai-chat' | 'anthropic-messages' | 'gemini-generate-content'; locale?: 'en' | 'zh-CN'; packaged?: RemoteCatalogSnapshot | null; remote?: RemoteCatalogSnapshot }) {
    const [value, setValue] = useState(initial)
    return <LocaleProvider locale={locale}><ModelCapabilityEditor protocol={protocol} modelId={modelId} catalogs={{ packaged: packaged ?? undefined, refreshed: remote }} value={value} onChange={(next) => { setValue(next); changes.push(next) }} /></LocaleProvider>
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

const summary = (): string => element.querySelector('summary')?.textContent ?? ''
const select = (label: string): HTMLButtonElement => {
    const found = element.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
    if (!found) throw new Error(`select ${label} missing`)
    return found
}
const button = (text: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((item) => item.textContent === text)
    if (!found) throw new Error(`button ${text} missing`)
    return found
}
const choose = async (label: string, value: string): Promise<void> => {
    const target = select(label)
    await act(async () => {
        choosePageControl(target, value)
    })
}
const type = async (input: HTMLInputElement, value: string): Promise<void> => {
    await act(async () => {
        // React tracks the input's value; going through the prototype setter makes the 'input' event count as a change.
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

describe('ModelCapabilityEditor', () => {
    it('names the profile source and starts a custom profile from the built-in one', async () => {
        await act(async () => { root.render(<Harness initial={undefined} modelId="o4-mini" />) })
        expect(summary()).toBe('Model capabilities · Built-in profile (catalog 2026-09-09)')
        expect(element.textContent).toContain('Built-in profiles come from the capability catalog')
        await act(async () => { button('Customize').click() })
        expect(changes).toHaveLength(1)
        expect(changes[0]).toMatchObject({ parameterStyle: 'openai.reasoning-effort', reasoning: { kind: 'effort' } })
        expect(changes[0]).not.toHaveProperty('schemaVersion')
        expect(changes[0]).not.toHaveProperty('modelPattern')
        expect(changes[0]).not.toHaveProperty('protocol')
        expect(summary()).toBe('Model capabilities · Custom')
    })

    it('starts an unknown model from the conservative profile and offers only the protocol’s styles', async () => {
        await act(async () => { root.render(<Harness initial={undefined} modelId="my-private-7b" />) })
        expect(summary()).toBe('Model capabilities · Unknown model')
        await act(async () => { button('Customize').click() })
        expect(changes[0]).toEqual({ reasoning: { kind: 'unsupported' }, temperature: { supported: false }, parameterStyle: 'none' })
        const choices = readPageControlChoices(select('Parameter style'))
        expect(choices.map(option => option.value)).toEqual(['none', 'openai.reasoning-effort', 'qwen.enable-thinking', 'compat.thinking-type', 'deepseek.thinking-effort'])
        expect(choices.map(option => option.label)).toContain('reasoning_effort (OpenAI o-series, GPT-5)')
        expect(choices.map(option => option.label)).toContain('thinking.type on/off (Kimi, GLM, DeepSeek-compatible)')
    })

    it('names the remote catalog as the source and starts a custom profile from the remote profile', async () => {
        await act(async () => { root.render(<Harness key="kimi" initial={undefined} modelId="kimi-k2.6" remote={TEST_CATALOG} />) })
        expect(summary()).toBe('Model capabilities · Remote catalog (models.dev 2026-09-19)')
        await act(async () => { button('Customize').click() })
        expect(changes[0]).toEqual({ reasoning: { kind: 'toggle', canDisable: true }, temperature: { supported: true, min: 0, max: 2, defaultValue: 1 }, maxOutputTokens: { min: 1, max: 262_144 }, parameterStyle: 'compat.thinking-type' })
        // A model only the packaged catalog lists keeps its built-in profile.
        await act(async () => { root.render(<Harness key="o4" initial={undefined} modelId="o4-mini" remote={TEST_CATALOG} locale="zh-CN" />) })
        expect(summary()).toBe('模型能力 · 内置档案（目录 2026-09-09）')
        await act(async () => { root.render(<Harness key="glm" initial={undefined} modelId="glm-5.3" remote={TEST_CATALOG} locale="zh-CN" />) })
        expect(summary()).toBe('模型能力 · 远程目录（models.dev 2026-09-19）')
    })

    it('leaves the date out when a corrected model is known without the packaged catalog', async () => {
        for (const [locale, text] of [['en', 'Model capabilities · Built-in profile'], ['zh-CN', '模型能力 · 内置档案']] as const) {
            await act(async () => { root.render(<Harness key={locale} initial={undefined} protocol="anthropic-messages" modelId="claude-opus-4-5" packaged={null} locale={locale} />) })
            expect(summary()).toBe(text)
        }
    })

    it('switching the style resets the reasoning kind to what the style expresses, and parses the effort ladder', async () => {
        const start: ModelCapabilityOverride = { reasoning: { kind: 'unsupported' }, temperature: { supported: false }, parameterStyle: 'none' }
        await act(async () => { root.render(<Harness initial={start} modelId="my-private-7b" />) })
        await choose('Parameter style', 'openai.reasoning-effort')
        expect(changes.at(-1)).toMatchObject({ parameterStyle: 'openai.reasoning-effort', reasoning: { kind: 'effort', values: ['low', 'medium', 'high'], defaultValue: 'medium' } })
        // A single-kind style shows no kind selector.
        expect(element.querySelector('button[role="combobox"][aria-label="Reasoning control"]')).toBeNull()

        const ladder = element.querySelector<HTMLInputElement>('input[maxlength="1100"]')
        if (!ladder) throw new Error('ladder input missing')
        await type(ladder, ' minimal, low ,low, high,  ')
        await act(async () => { ladder.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
        expect(changes.at(-1)).toMatchObject({ reasoning: { kind: 'effort', values: ['minimal', 'low', 'high'] } })
        // The old default `medium` is gone from the ladder, so no default remains.
        expect(changes.at(-1)?.reasoning).not.toHaveProperty('defaultValue')
        await choose('Default level', 'high')
        expect(changes.at(-1)).toMatchObject({ reasoning: { defaultValue: 'high' } })

        // Qwen expresses two kinds: the selector appears and starts on the switch.
        await choose('Parameter style', 'qwen.enable-thinking')
        expect(changes.at(-1)).toMatchObject({ parameterStyle: 'qwen.enable-thinking', reasoning: { kind: 'toggle', canDisable: true } })
        expect(readPageControlChoices(select('Reasoning control')).map(option => option.value)).toEqual(['unsupported', 'budget', 'toggle'])
        await choose('Reasoning control', 'budget')
        expect(changes.at(-1)).toMatchObject({ reasoning: { kind: 'budget', minTokens: 1024, maxTokens: 32_000 } })
    })

    it('flags inverted ranges with the schema sub-code and resets to the catalog', async () => {
        const start: ModelCapabilityOverride = { reasoning: { kind: 'unsupported' }, temperature: { supported: true, min: 1.5, max: 1 }, parameterStyle: 'none' }
        await act(async () => { root.render(<Harness initial={start} modelId="my-private-7b" locale="zh-CN" />) })
        expect(summary()).toBe('模型能力 · 自定义')
        expect(element.querySelector('[role="status"]')?.textContent).toBe('模型能力中有一个最小值大于最大值。')
        await act(async () => { button('恢复为目录档案').click() })
        expect(changes).toEqual([undefined])
        expect(summary()).toBe('模型能力 · 未知模型')
    })

    it('temperature, output limits and the reasoning constraint are switches over data only', async () => {
        const start: ModelCapabilityOverride = { reasoning: { kind: 'unsupported' }, temperature: { supported: false }, parameterStyle: 'none' }
        await act(async () => { root.render(<Harness initial={start} modelId="claude-x" protocol="anthropic-messages" />) })
        const checkbox = (text: string): HTMLInputElement => {
            const label = Array.from(element.querySelectorAll('label.checkbox')).find((item) => item.textContent === text)
            const input = label?.querySelector('input')
            if (!input) throw new Error(`checkbox ${text} missing`)
            return input
        }
        await act(async () => { checkbox('Accepts a temperature').click() })
        expect(changes.at(-1)?.temperature).toEqual({ supported: true, min: 0, max: 1 })
        await act(async () => { checkbox('Accepts a max output tokens limit').click() })
        expect(changes.at(-1)?.maxOutputTokens).toEqual({ min: 1, max: 8192 })
        await act(async () => { checkbox('Don’t send temperature while reasoning is on').click() })
        expect(changes.at(-1)?.constraints).toEqual([{ when: 'reasoning-enabled', disable: 'temperature' }])
        await act(async () => { checkbox('Don’t send temperature while reasoning is on').click() })
        expect(changes.at(-1)).not.toHaveProperty('constraints')
        expect(JSON.stringify(changes)).not.toMatch(/=>|function/)
    })
})
