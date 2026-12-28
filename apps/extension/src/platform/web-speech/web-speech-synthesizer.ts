import { speechLanguageTag, splitSpeechText } from '@limid/core/speech'

/**
 * Web Speech adapter for extension pages and the Quick UI host page. No permissions, no worker
 * involvement: speech runs where the UI runs. Never imported by the Service Worker.
 */
export interface SpeechVoiceInfo {
    voiceURI: string
    name: string
    lang: string
    localService: boolean
    default: boolean
}

export interface SpeakRequest {
    text: string
    /** Application language code such as 'en' or 'zh-Hans'; undefined lets the browser pick. */
    language?: string | undefined
    rate: number
    /** Preferred voice; falls back to language matching when it is not installed. */
    voiceURI?: string | undefined
}

export interface SpeechSynthesizer {
    readonly available: boolean
    voices(): Promise<SpeechVoiceInfo[]>
    /** Resolves when speech finishes or is cancelled; rejects with a UI-safe Error when it cannot play. */
    speak(request: SpeakRequest, signal: AbortSignal): Promise<void>
    cancel(): void
}

/** Structural subset of `window.speechSynthesis`. */
export interface SpeechSynthesisLike {
    readonly paused: boolean
    speak(utterance: SpeechSynthesisUtterance): void
    cancel(): void
    resume(): void
    getVoices(): SpeechSynthesisVoice[]
    addEventListener(type: 'voiceschanged', listener: () => void): void
    removeEventListener(type: 'voiceschanged', listener: () => void): void
}

export interface WebSpeechSynthesizerOptions {
    synthesis?: SpeechSynthesisLike | undefined
    createUtterance?: (text: string) => SpeechSynthesisUtterance
    split?: (text: string) => string[]
    /** How long to wait for `voiceschanged` while the voice list is still empty. A system without voices never sends it; speech then starts without a chosen voice. */
    voiceTimeoutMs?: number
}

/** Stable failure sub-codes the UI localizes. */
export type SpeechFailureReason = 'not-allowed' | 'unavailable' | 'no-voice' | 'audio-busy' | 'network' | 'text-too-long' | 'unknown'

const SPEECH_MESSAGES: Record<SpeechFailureReason, string> = {
    'not-allowed': 'The browser blocked speech. Click the button again to allow it.',
    'unavailable': 'Speech is not available on this device.',
    'no-voice': 'No voice is installed for this language.',
    'audio-busy': 'Audio output is busy or unavailable.',
    'network': 'This voice needs a network connection.',
    'text-too-long': 'The text is too long to read aloud.',
    'unknown': 'Could not read this text aloud.',
}

/** Thrown by `speak`; `message` is an English fallback, `reason` is what the UI shows. */
export class SpeechError extends Error {
    constructor(readonly reason: SpeechFailureReason) {
        super(SPEECH_MESSAGES[reason])
        this.name = 'SpeechError'
    }
}

export function speechFailureReason(code: string | undefined): SpeechFailureReason {
    switch (code) {
        case 'not-allowed':
            return 'not-allowed'
        case 'synthesis-unavailable':
        case 'synthesis-failed':
            return 'unavailable'
        case 'language-unavailable':
        case 'voice-unavailable':
            return 'no-voice'
        case 'audio-busy':
        case 'audio-hardware':
            return 'audio-busy'
        case 'network':
            return 'network'
        case 'text-too-long':
            return 'text-too-long'
        default:
            return 'unknown'
    }
}

export function describeSpeechError(code: string | undefined): string {
    return SPEECH_MESSAGES[speechFailureReason(code)]
}

function normalizeTag(tag: string): string {
    return tag.replace('_', '-').toLowerCase()
}

// macOS installs these next to its regular voices: jokes, voices from the 1980s and the Eloquence set. A name shared by
// several languages carries the language in brackets; Grandma and Grandpa can be translated.
const ODD_VOICE = /^(?:Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Good News|Hysterical|Jester|Organ|Pipe Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley|奶奶|爷爷)(?: ?[(（]|$)/

/** Chrome lists macOS voices by name, which puts Albert before Samantha; the odd ones go last. */
export function regularVoicesFirst<T extends { name: string }>(voices: readonly T[]): T[] {
    return [...voices.filter((voice) => !ODD_VOICE.test(voice.name)), ...voices.filter((voice) => ODD_VOICE.test(voice.name))]
}

/** Preferred voice by URI, else exact tag match, else primary-language match. Voices on this device come before online ones, which receive the text. */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], tag: string | undefined, voiceURI: string | undefined): SpeechSynthesisVoice | undefined {
    if (voiceURI) {
        const preferred = voices.find((voice) => voice.voiceURI === voiceURI)
        if (preferred) return preferred
    }
    if (!tag) return undefined
    const wanted = normalizeTag(tag)
    const primary = wanted.split('-')[0] ?? wanted
    const rank = (matches: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined => {
        const local = matches.filter((voice) => voice.localService)
        const candidates = regularVoicesFirst(local.length > 0 ? local : matches)
        return candidates.find((voice) => voice.default) ?? candidates[0]
    }
    const exact = voices.filter((voice) => normalizeTag(voice.lang) === wanted)
    if (exact.length > 0) return rank(exact)
    return rank(voices.filter((voice) => normalizeTag(voice.lang).split('-')[0] === primary))
}

export function createWebSpeechSynthesizer(options: WebSpeechSynthesizerOptions = {}): SpeechSynthesizer {
    const synthesis = options.synthesis ?? (typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis)
    const createUtterance = options.createUtterance ?? ((text: string) => new SpeechSynthesisUtterance(text))
    const split = options.split ?? ((text: string) => splitSpeechText(text))
    const voiceTimeoutMs = options.voiceTimeoutMs ?? 1_000
    const available = synthesis !== undefined && (options.createUtterance !== undefined || typeof SpeechSynthesisUtterance === 'function')
    let generation = 0

    const rawVoices = (): Promise<SpeechSynthesisVoice[]> => {
        if (!synthesis) return Promise.resolve([])
        const immediate = synthesis.getVoices()
        if (immediate.length > 0) return Promise.resolve(immediate)
        // Chrome fills the list asynchronously on first use.
        return new Promise((resolve) => {
            const finish = (): void => {
                clearTimeout(timer)
                synthesis.removeEventListener('voiceschanged', finish)
                resolve(synthesis.getVoices())
            }
            const timer = setTimeout(finish, voiceTimeoutMs)
            synthesis.addEventListener('voiceschanged', finish)
        })
    }

    return {
        available,
        voices: async () => (await rawVoices()).map((voice) => ({ voiceURI: voice.voiceURI, name: voice.name, lang: voice.lang, localService: voice.localService, default: voice.default })),
        async speak(request, signal) {
            if (!synthesis || !available) throw new SpeechError('unavailable')
            const chunks = split(request.text)
            if (chunks.length === 0 || signal.aborted) return
            const token = ++generation
            // One sequence per page: stop whatever is still speaking, including our own previous request.
            synthesis.cancel()
            const voices = await rawVoices()
            if (signal.aborted || token !== generation) return
            const tag = request.language ? speechLanguageTag(request.language) : undefined
            const voice = pickVoice(voices, tag, request.voiceURI)
            await new Promise<void>((resolve, reject) => {
                // Referenced until the end: Chrome drops callbacks of garbage-collected utterances.
                const utterances: SpeechSynthesisUtterance[] = []
                let index = 0
                let settled = false
                const finish = (error?: Error): void => {
                    if (settled) return
                    settled = true
                    signal.removeEventListener('abort', onAbort)
                    utterances.length = 0
                    if (error) reject(error)
                    else resolve()
                }
                const onAbort = (): void => {
                    synthesis.cancel()
                    finish()
                }
                const next = (): void => {
                    if (settled) return
                    if (signal.aborted || token !== generation) {
                        finish()
                        return
                    }
                    const chunk = chunks[index]
                    if (chunk === undefined) {
                        finish()
                        return
                    }
                    index += 1
                    const utterance = createUtterance(chunk)
                    const lang = voice?.lang ?? tag
                    if (lang) utterance.lang = lang
                    utterance.rate = request.rate
                    if (voice) utterance.voice = voice
                    utterance.onend = () => {
                        next()
                    }
                    utterance.onerror = (event) => {
                        // Our own cancel(), or another page taking over the engine: not a failure.
                        if (event.error === 'interrupted' || event.error === 'canceled') {
                            finish()
                            return
                        }
                        finish(new SpeechError(speechFailureReason(event.error)))
                    }
                    utterances.push(utterance)
                    synthesis.speak(utterance)
                    if (synthesis.paused) synthesis.resume()
                }
                signal.addEventListener('abort', onAbort, { once: true })
                next()
            })
        },
        cancel() {
            generation += 1
            synthesis?.cancel()
        },
    }
}
