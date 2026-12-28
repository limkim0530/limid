import type { SpeakRequest, SpeechSynthesizer } from '../platform/web-speech/web-speech-synthesizer'

export function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

export function recordingSpeech(available = true) {
    const requests: { request: SpeakRequest; signal: AbortSignal; pending: { promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void } }[] = []
    const synthesizer: SpeechSynthesizer = {
        available, voices: async () => [], cancel: () => undefined,
        speak: (request, signal) => {
            const pending = deferred<undefined>()
            requests.push({ request, signal, pending: { ...pending, resolve: () => pending.resolve(undefined) } })
            return pending.promise
        },
    }
    return { synthesizer, requests }
}
