import type { BrowserContext, Page } from '@playwright/test'
import { expect } from './extension'

export interface RecordedSpeech { text: string; lang: string; rate: number; voice: string | null; cancelled: boolean }
interface SpeechRecording { calls: RecordedSpeech[]; cancels: number; end(index: number): void; fail(index: number, code: string): void }

/** E2E-only browser API substitute; success here proves call semantics, not OS audio quality. */
function installRecordingSpeech(): void {
    const calls: RecordedSpeech[] = [], utterances: Utterance[] = []
    let active: number | undefined
    const voices = ['en-US', 'fr-FR', 'ja-JP', 'zh-CN', 'zh-TW'].map(lang => ({ voiceURI: `controlled-${lang}`, name: lang, lang, localService: true, default: true }))
    class Utterance {
        text: string; lang = ''; rate = 1; voice: { voiceURI: string } | null = null
        onend: ((event: unknown) => void) | null = null; onerror: ((event: { error: string }) => void) | null = null
        constructor(text = '') { this.text = text }
    }
    const recording: SpeechRecording = {
        calls, cancels: 0,
        end: index => { if (active === index) active = undefined; utterances[index]?.onend?.({}) },
        fail: (index, error) => { if (active === index) active = undefined; utterances[index]?.onerror?.({ error }) },
    }
    const synthesis = {
        paused: false, getVoices: () => voices,
        speak: (utterance: Utterance) => { active = calls.length; utterances.push(utterance); calls.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate, voice: utterance.voice?.voiceURI ?? null, cancelled: false }) },
        cancel: () => { recording.cancels += 1; if (active !== undefined) calls[active]!.cancelled = true; active = undefined },
        resume: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined,
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true })
    Object.assign(window, { __inlineSpeech: recording })
}

export const recordPageSpeech = (context: BrowserContext) => context.addInitScript(installRecordingSpeech)
export const pageSpeech = (page: Page) => page.evaluate(() => (window as unknown as { __inlineSpeech: SpeechRecording }).__inlineSpeech.calls)
export const finishPageSpeech = (page: Page, index: number, error?: string) => page.evaluate(({ index, error }) => {
    const recording = (window as unknown as { __inlineSpeech: SpeechRecording }).__inlineSpeech
    if (error) recording.fail(index, error); else recording.end(index)
}, { index, error })

/** Patch only the extension's isolated content world, before Quick creates its adapter. No product seam is added. */
export async function recordContentSpeech(context: BrowserContext, page: Page, extensionId: string) {
    const session = await context.newCDPSession(page)
    const worlds: { id: number; origin: string; name: string; auxData?: { isDefault?: boolean } }[] = []
    session.on('Runtime.executionContextCreated', ({ context }) => { worlds.push(context) })
    await session.send('Runtime.enable')
    await expect.poll(() => worlds.some(world => !world.auxData?.isDefault && (world.origin.includes(extensionId) || world.name.includes(extensionId)))).toBe(true)
    const world = worlds.find(world => !world.auxData?.isDefault && (world.origin.includes(extensionId) || world.name.includes(extensionId)))!
    const evaluate = async (expression: string) => {
        const result = await session.send('Runtime.evaluate', { expression, contextId: world.id, returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) throw new Error('Controlled content speech evaluation failed: ' + result.exceptionDetails.text)
        return result.result.value as unknown
    }
    await evaluate(`(${installRecordingSpeech.toString()})()`)
    return {
        calls: async () => await evaluate('globalThis.__inlineSpeech.calls') as RecordedSpeech[],
        finish: async (index: number, error?: string) => { await evaluate(`globalThis.__inlineSpeech.${error ? 'fail' : 'end'}(${index}${error ? ',' + JSON.stringify(error) : ''})`) },
        dispose: () => session.detach(),
    }
}
