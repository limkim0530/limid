import type { RecognitionEngine, RecognitionLanguage } from './engine'
import { outputSize } from './image'

/** Without any Chinese character the English data reads the same picture better: fewer lost spaces. */
const HAN = /\p{Script=Han}/u

/** A fresh, terminable worker owns each reading and all of its WASM memory. */
function read(png: Blob, language: RecognitionLanguage, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        let worker: Worker | undefined
        let done = false
        const stop = () => finish()
        function finish(text?: string) {
            if (done) return
            done = true
            signal.removeEventListener('abort', stop)
            worker?.terminate()
            if (text === undefined) reject(Error('Local recognition failed or stopped'))
            else resolve(text)
        }
        if (signal.aborted) { stop(); return }
        signal.addEventListener('abort', stop)
        try {
            worker = new Worker('/ocr-worker.js')
            worker.onerror = event => { event.preventDefault(); finish() }
            worker.onmessageerror = () => finish()
            worker.onmessage = ({ data }: MessageEvent<unknown>) => finish(typeof data === 'string' ? data : undefined)
            worker.postMessage({ png, language })
        } catch { finish() }
    })
}

/** Recognition on this device: the picture never leaves the page. */
export function localEngine(language: RecognitionLanguage): RecognitionEngine {
    return {
        timeoutMs: 60_000,
        size: selection => outputSize(selection, 2),
        encode: canvas => canvas.convertToBlob({ type: 'image/png' }),
        async recognize(png, signal) {
            const text = await read(png, language, signal)
            if (language !== 'en' && text.trim() && !HAN.test(text)) {
                const english = await read(png, 'en', signal).catch(() => '')
                if (english.trim()) return { text: english }
            }
            return { text }
        },
    }
}
