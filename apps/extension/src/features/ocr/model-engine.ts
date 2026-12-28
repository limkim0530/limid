import type { PublicError } from '@limid/contracts'
import type { RecognitionStart } from '@limid/contracts/recognition'
import { requestRecognition, type RecognitionConnect } from '../../platform/chrome/runtime/recognition-port-client'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import type { RecognitionEngine } from './engine'
import { outputSize } from './image'

/** Mirrors `MAX_RECOGNITION_IMAGE_LENGTH` without its schema module; a test asserts both agree. */
export const MODEL_IMAGE_LIMIT = 5_000_000
/** A larger PNG goes out as JPEG; its base64 form still fits the limit above. */
export const MODEL_PNG_BYTES = 3.5 * 1024 ** 2

/** The configured model was deleted: say so, and send nothing to another one. */
export const RECOGNITION_MODEL_GONE: PublicError = { code: 'CONFIG_INVALID', message: 'The recognition model no longer exists.', retryable: false, reason: 'recognition-model-gone' }

function toBase64(image: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => { const url = reader.result as string; resolve(url.slice(url.indexOf(',') + 1)) }
        reader.onerror = () => reject(Error('The picture could not be read'))
        reader.readAsDataURL(image)
    })
}

/** Recognition by the model the page has named. The picture keeps its own pixels and goes out once. */
export function modelEngine(connect: RecognitionConnect, { providerId, modelId }: Pick<RecognitionStart['payload'], 'providerId' | 'modelId'>): RecognitionEngine {
    return {
        size: selection => outputSize(selection, 1),
        async encode(canvas) {
            const png = await canvas.convertToBlob({ type: 'image/png' })
            return png.size <= MODEL_PNG_BYTES ? png : canvas.convertToBlob({ type: 'image/jpeg', quality: .9 })
        },
        async recognize(image, signal) {
            const data = await toBase64(image)
            signal.throwIfAborted()
            if (data.length > MODEL_IMAGE_LIMIT) throw new RequestError({ code: 'UNKNOWN', message: 'The picture is too large.', retryable: false, reason: 'image-too-large' })
            return requestRecognition(connect, { providerId, modelId, image: { mimeType: image.type === 'image/png' ? 'image/png' : 'image/jpeg', data } }, signal)
        },
    }
}
