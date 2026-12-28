import type { PublicError } from '@limid/contracts'
import { isPublicErrorCarrier } from '../../i18n/describe-error'
import type { RecognitionEngine, Reading } from './engine'
import { crop, type Region } from './image'

export type Outcome = Reading | { error: PublicError } | 'empty' | 'timeout' | 'failed' | 'stopped'

export function recognize(image: ImageBitmap, region: Region, engine: RecognitionEngine, signal: AbortSignal): Promise<Outcome> {
    return new Promise(resolve => {
        const operation = new AbortController()
        let done = false
        const timer = engine.timeoutMs === undefined ? undefined : setTimeout(() => finish('timeout'), engine.timeoutMs)
        const stop = () => finish('stopped')
        function finish(result: Outcome) {
            if (done) return
            done = true
            clearTimeout(timer)
            signal.removeEventListener('abort', stop)
            operation.abort()
            resolve(result)
        }
        if (signal.aborted) { stop(); return }
        signal.addEventListener('abort', stop)
        async function start() {
            const canvas = crop(image, region, engine.size(region))
            let picture: Blob
            try { picture = await engine.encode(canvas) }
            finally { canvas.width = 0 }
            if (done) return
            const { text, truncated } = await engine.recognize(picture, operation.signal)
            finish(text.trim() ? { text: text.replace(/\r\n?/g, '\n'), ...(truncated ? { truncated } : {}) } : 'empty')
        }
        void start().catch((reason: unknown) => finish(isPublicErrorCarrier(reason) ? { error: reason.error } : 'failed'))
    })
}
