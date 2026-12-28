import { CODE_RENDERER_KEY, MATH_RENDERER_KEY, type CodeRenderer, type MathRenderer } from './renderer-api'

/** WXT IIFEs cannot code-split: import these separately built scripts by their extension URLs. */
export function loader<T>(key: string, filename: string, validate?: (value: unknown) => T | undefined, failed?: () => void): () => Promise<T> {
    let pending: Promise<T> | undefined
    const read = (): T | undefined => {
        const value = (globalThis as Record<string, unknown>)[key]
        return validate ? validate(value) : value as T | undefined
    }
    return () => {
        const registered = read()
        if (registered) return Promise.resolve(registered)
        pending ??= (async () => {
            const url = chrome.runtime.getURL(filename)
            await import(/* @vite-ignore */ url)
            const renderer = read()
            if (!renderer) throw new Error('UI is unavailable')
            return renderer
        })().catch((error: unknown) => {
            pending = undefined
            failed?.()
            throw error
        })
        return pending
    }
}

/** A UI deadline leaves the shared import alive; only an import error needs a new URL. */
export function timedUiLoader<T>(key: string, filename: string, validate?: (value: unknown) => T | undefined): () => Promise<T> {
    const createLoad = (attempt: number): (() => Promise<T>) => loader<T>(key, filename + (attempt ? `?retry=${attempt}` : ''), validate, () => { current = createLoad(++retry) })
    let retry = 0, current = createLoad(retry), pending: Promise<T> | undefined
    return () => {
        if (pending) return pending
        let timer: ReturnType<typeof setTimeout> | undefined
        pending = Promise.race([current(), new Promise<never>((_resolve, reject) => { timer = setTimeout(reject, 5000, new Error('UI is unavailable')) })])
            .catch((reason: unknown) => { pending = undefined; throw reason }).finally(() => clearTimeout(timer))
        return pending
    }
}

export const loadMathRenderer = loader<MathRenderer>(MATH_RENDERER_KEY, '/math-renderer.js')
export const loadCodeRenderer = loader<CodeRenderer>(CODE_RENDERER_KEY, '/code-renderer.js')
