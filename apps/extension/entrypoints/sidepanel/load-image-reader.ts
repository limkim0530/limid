import type { ImageReader } from '../../src/features/ocr/ImageReader'

interface ReaderModule { ImageReader: typeof ImageReader }
let pending: Promise<ReaderModule> | undefined
let attempt = 0

export function loadImageReader(): Promise<ReaderModule> {
    if (!pending) {
        // Keep the first import visible to the build graph. Chromium caches failed imports, so retries need a new URL.
        const url = (import.meta.env.COMMAND === 'serve' ? '/src/features/ocr/ImageReader.tsx' : '/chunks/ImageReader.js') + `?retry=${attempt}`
        const load = attempt ? import(/* @vite-ignore */ url) as Promise<ReaderModule> : import('../../src/features/ocr/ImageReader')
        pending = load.catch((error: unknown) => { pending = undefined; attempt++; throw error })
    }
    return pending
}
