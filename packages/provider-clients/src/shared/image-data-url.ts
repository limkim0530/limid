import type { ChatMessage } from '@limid/core'

/** Both OpenAI protocols take a picture as a data URL. */
export function imageDataUrl({ mimeType, data }: NonNullable<ChatMessage['image']>): string {
    return `data:${mimeType};base64,${data}`
}
