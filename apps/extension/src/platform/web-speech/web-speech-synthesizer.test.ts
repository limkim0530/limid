import { afterEach, describe, expect, it, vi } from 'vitest'
import { setImmediate as nextTask } from 'node:timers/promises'
import { createWebSpeechSynthesizer, describeSpeechError, pickVoice, regularVoicesFirst, SpeechError, speechFailureReason, type SpeechSynthesisLike } from './web-speech-synthesizer'

class FakeUtterance {
    text: string
    lang = ''
    rate = 1
    voice: SpeechSynthesisVoice | null = null
    onend: ((event: SpeechSynthesisEvent) => void) | null = null
    onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null
    constructor(text: string) {
        this.text = text
    }
}

const voice = (lang: string, extra: Partial<SpeechSynthesisVoice> = {}): SpeechSynthesisVoice => ({ voiceURI: `${lang}-voice`, name: `${lang} voice`, lang, localService: true, default: false, ...extra })

class FakeSynthesis implements SpeechSynthesisLike {
    paused = false
    spoken: FakeUtterance[] = []
    cancels = 0
    voicesList: SpeechSynthesisVoice[] = []
    private listeners = new Set<() => void>()
    private pending: FakeUtterance | undefined
    speak(utterance: SpeechSynthesisUtterance): void {
        const fake = utterance as unknown as FakeUtterance
        this.spoken.push(fake)
        this.pending = fake
    }
    cancel(): void {
        this.cancels += 1
        const current = this.pending
        this.pending = undefined
        current?.onerror?.({ error: 'interrupted' } as unknown as SpeechSynthesisErrorEvent)
    }
    resume(): void {
        this.paused = false
    }
    getVoices(): SpeechSynthesisVoice[] {
        return this.voicesList
    }
    addEventListener(_type: 'voiceschanged', listener: () => void): void {
        this.listeners.add(listener)
    }
    removeEventListener(_type: 'voiceschanged', listener: () => void): void {
        this.listeners.delete(listener)
    }
    end(): void {
        const current = this.pending
        this.pending = undefined
        current?.onend?.({} as SpeechSynthesisEvent)
    }
    fail(error: string): void {
        const current = this.pending
        this.pending = undefined
        current?.onerror?.({ error } as unknown as SpeechSynthesisErrorEvent)
    }
    publishVoices(voices: SpeechSynthesisVoice[]): void {
        this.voicesList = voices
        for (const listener of this.listeners) listener()
    }
}

const tick = nextTask
afterEach(() => vi.useRealTimers())

function setup(options: { voices?: SpeechSynthesisVoice[]; split?: (text: string) => string[]; voiceTimeoutMs?: number } = {}) {
    const synthesis = new FakeSynthesis()
    synthesis.voicesList = options.voices ?? [voice('en-US', { default: true }), voice('zh-CN')]
    const synthesizer = createWebSpeechSynthesizer({
        synthesis,
        createUtterance: (text) => new FakeUtterance(text) as unknown as SpeechSynthesisUtterance,
        split: options.split ?? ((text) => [text]),
        ...(options.voiceTimeoutMs === undefined ? {} : { voiceTimeoutMs: options.voiceTimeoutMs }),
    })
    return { synthesis, synthesizer }
}

describe('pickVoice', () => {
    const voices = [voice('en-US', { voiceURI: 'remote-en', localService: false }), voice('en-US', { voiceURI: 'local-en' }), voice('en_GB', { default: true }), voice('zh-CN')]

    it('prefers the requested voice, then the exact tag, ranking default and local voices first', () => {
        expect(pickVoice(voices, 'en-US', 'zh-CN-voice')?.voiceURI).toBe('zh-CN-voice')
        expect(pickVoice(voices, 'en-US', 'missing')?.voiceURI).toBe('local-en')
        expect(pickVoice(voices, 'en-GB', undefined)?.voiceURI).toBe('en_GB-voice')
    })

    it('uses an online voice by itself only when this device has none for the language, even if the browser prefers it', () => {
        const online = voice('zh-CN', { voiceURI: 'online', localService: false, default: true })
        expect(pickVoice([online, voice('zh-CN')], 'zh-CN', undefined)?.voiceURI).toBe('zh-CN-voice')
        expect(pickVoice([online, voice('en-US')], 'zh-CN', undefined)?.voiceURI).toBe('online')
        expect(pickVoice([online, voice('zh-CN')], 'zh-CN', 'online')?.voiceURI).toBe('online')
    })

    it('falls back to the primary language and to nothing when unsupported', () => {
        expect(pickVoice(voices, 'zh-TW', undefined)?.voiceURI).toBe('zh-CN-voice')
        expect(pickVoice(voices, 'ja-JP', undefined)).toBeUndefined()
        expect(pickVoice(voices, undefined, undefined)).toBeUndefined()
    })

    it('reads with a regular macOS voice, not the first by name, unless the odd one was chosen or is all there is', () => {
        // Chrome puts the system voice first and marks only that one as default; the rest follow by name.
        const mac = (name: string, lang: string, extra: Partial<SpeechSynthesisVoice> = {}) => voice(lang, { name, voiceURI: name, ...extra })
        const chinese = [mac('婷婷', 'zh-CN', { default: true }), mac('Albert', 'en-US'), mac('Bad News', 'en-US'), mac('Eddy (英语（美国）)', 'en-US'), mac('Fred', 'en-US'), mac('Samantha', 'en-US'), mac('Zarvox', 'en-US')]
        const english = [mac('Samantha', 'en-US', { default: true }), mac('Eddy (Chinese (China mainland))', 'zh-CN'), mac('Eddy (Finnish (Finland))', 'fi-FI'), mac('Tingting', 'zh-CN'), mac('Google suomi', 'fi-FI', { localService: false })]
        expect(pickVoice(chinese, 'en-US', undefined)?.name).toBe('Samantha')
        expect(pickVoice(chinese, 'zh-CN', undefined)?.name).toBe('婷婷')
        expect(pickVoice(chinese, 'en-US', 'Albert')?.name).toBe('Albert')
        expect(pickVoice(english, 'zh-CN', undefined)?.name).toBe('Tingting')
        // Reading stays on this device even when its only voice is an odd one.
        expect(pickVoice(english, 'fi-FI', undefined)?.name).toBe('Eddy (Finnish (Finland))')
        expect(pickVoice([mac('Albert', 'en-US', { default: true }), mac('Samantha', 'en-US')], 'en-US', undefined)?.name).toBe('Albert')
        expect(regularVoicesFirst([{ name: 'Reed' }, { name: 'Reeda' }, { name: 'Microsoft Fred' }]).map((item) => item.name)).toEqual(['Reeda', 'Microsoft Fred', 'Reed'])
    })
})

describe('createWebSpeechSynthesizer', () => {
    it('speaks chunks in order with the matched voice, rate and language and resolves at the end', async () => {
        const { synthesis, synthesizer } = setup({ split: () => ['first chunk', 'second chunk'] })
        const finished = synthesizer.speak({ text: 'ignored by the fake splitter', language: 'zh-Hans', rate: 1.4 }, new AbortController().signal)
        await tick()
        expect(synthesis.cancels).toBe(1)
        expect(synthesis.spoken).toHaveLength(1)
        expect(synthesis.spoken[0]).toMatchObject({ text: 'first chunk', lang: 'zh-CN', rate: 1.4 })
        expect(synthesis.spoken[0]!.voice?.voiceURI).toBe('zh-CN-voice')
        synthesis.end()
        expect(synthesis.spoken.map((utterance) => utterance.text)).toEqual(['first chunk', 'second chunk'])
        synthesis.end()
        await expect(finished).resolves.toBeUndefined()
    })

    it('uses a preferred voice by URI and only the language tag when no voice matches', async () => {
        const { synthesis, synthesizer } = setup()
        void synthesizer.speak({ text: 'x', language: 'ja', rate: 1 }, new AbortController().signal)
        await tick()
        expect(synthesis.spoken[0]).toMatchObject({ lang: 'ja-JP', voice: null })
        synthesis.end()
        void synthesizer.speak({ text: 'y', language: 'ja', rate: 1, voiceURI: 'en-US-voice' }, new AbortController().signal)
        await tick()
        expect(synthesis.spoken[1]!.voice?.voiceURI).toBe('en-US-voice')
        expect(synthesis.spoken[1]!.lang).toBe('en-US')
    })

    it('waits for voiceschanged before choosing a voice, with a timeout fallback', async () => {
        const { synthesis, synthesizer } = setup({ voices: [] })
        const finished = synthesizer.speak({ text: 'x', language: 'zh-Hans', rate: 1 }, new AbortController().signal)
        await tick()
        expect(synthesis.spoken).toHaveLength(0)
        synthesis.publishVoices([voice('zh-CN')])
        await tick()
        expect(synthesis.spoken[0]!.voice?.voiceURI).toBe('zh-CN-voice')
        synthesis.end()
        await finished
        vi.useFakeTimers()
        const timed = setup({ voices: [], voiceTimeoutMs: 5 })
        const timedSpeaking = timed.synthesizer.speak({ text: 'x', language: 'zh-Hans', rate: 1 }, new AbortController().signal)
        await vi.advanceTimersByTimeAsync(4)
        expect(timed.synthesis.spoken).toHaveLength(0)
        await vi.advanceTimersByTimeAsync(1)
        expect(timed.synthesis.spoken[0]).toMatchObject({ lang: 'zh-CN', voice: null })
        timed.synthesis.end(); await timedSpeaking
    })

    it('abort cancels the engine and stops before the next chunk', async () => {
        const { synthesis, synthesizer } = setup({ split: () => ['a', 'b', 'c'] })
        const controller = new AbortController()
        const finished = synthesizer.speak({ text: 'x', rate: 1 }, controller.signal)
        await tick()
        controller.abort()
        await expect(finished).resolves.toBeUndefined()
        expect(synthesis.cancels).toBe(2)
        synthesis.end()
        expect(synthesis.spoken).toHaveLength(1)
    })

    it('a new speak() or cancel() ends the previous sequence without an error', async () => {
        const { synthesis, synthesizer } = setup({ split: () => ['a', 'b'] })
        const first = synthesizer.speak({ text: 'x', rate: 1 }, new AbortController().signal)
        await tick()
        const second = synthesizer.speak({ text: 'y', rate: 1 }, new AbortController().signal)
        await expect(first).resolves.toBeUndefined()
        await tick()
        expect(synthesis.spoken).toHaveLength(2)
        synthesizer.cancel()
        await expect(second).resolves.toBeUndefined()
        synthesis.end()
        expect(synthesis.spoken).toHaveLength(2)
    })

    it('maps engine errors to safe messages and treats canceled as completion', async () => {
        const { synthesis, synthesizer } = setup()
        const blocked = synthesizer.speak({ text: 'x', rate: 1 }, new AbortController().signal)
        await tick()
        synthesis.fail('not-allowed')
        await expect(blocked).rejects.toThrow(describeSpeechError('not-allowed'))
        await expect(blocked).rejects.toMatchObject({ name: 'SpeechError', reason: 'not-allowed' })
        const canceled = synthesizer.speak({ text: 'x', rate: 1 }, new AbortController().signal)
        await tick()
        synthesis.fail('canceled')
        await expect(canceled).resolves.toBeUndefined()
        expect(describeSpeechError('something-new')).toBe('Could not read this text aloud.')
        expect(speechFailureReason('something-new')).toBe('unknown')
        expect(speechFailureReason('voice-unavailable')).toBe('no-voice')
        expect(new SpeechError('network').message).toBe('This voice needs a network connection.')
    })

    it('resolves immediately for empty text and reports when speech is unavailable', async () => {
        const { synthesis, synthesizer } = setup({ split: () => [] })
        await expect(synthesizer.speak({ text: '   ', rate: 1 }, new AbortController().signal)).resolves.toBeUndefined()
        expect(synthesis.spoken).toHaveLength(0)
        const missing = createWebSpeechSynthesizer({ synthesis: undefined, createUtterance: (text) => new FakeUtterance(text) as unknown as SpeechSynthesisUtterance })
        expect(missing.available).toBe(false)
        await expect(missing.speak({ text: 'x', rate: 1 }, new AbortController().signal)).rejects.toThrow(/not available/)
        expect(await missing.voices()).toEqual([])
    })
})
