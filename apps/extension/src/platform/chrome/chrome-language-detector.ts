import type { LanguageDetection, LanguageDetectionOutcome } from '@limid/core/language'

export type LanguageDetector = (text: string, signal: AbortSignal) => Promise<LanguageDetectionOutcome>

/** The native callback cannot be withdrawn; an abort retires it before any caller can use it. A late answer is waited for: without it the direction may be wrong. */
export function createChromeLanguageDetector(detect: (text: string, callback: (result: LanguageDetection) => void) => void,
    lastError: () => unknown = () => undefined): LanguageDetector {
    return (text, signal) => new Promise((resolve, reject) => {
        let settled = false
        const finish = (outcome: LanguageDetectionOutcome): void => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', abort)
            resolve(outcome)
        }
        const abort = (): void => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', abort)
            reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
        }
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) { abort(); return }
        try {
            detect(text, result => {
                // Read runtime.lastError even for a retired callback, to acknowledge native failures.
                const error = lastError()
                if (error || !result || !Array.isArray(result.languages)) finish({ reason: 'detection-failed' })
                else finish({ result })
            })
        } catch { finish({ reason: 'detection-failed' }) }
    })
}
