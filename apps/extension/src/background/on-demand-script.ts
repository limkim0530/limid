/** Structural subset of a `zod/mini` schema: the worker has the schemas already, so its scripts are handed them and carry none. */
export interface Schema<T> { safeParse(raw: unknown): { success: true; data: T } | { success: false } }

/**
 * A packaged classic script of the worker that leaves a factory under `key`. `load` works on later wakes without
 * `import()`, because the script was imported once while the worker was installed.
 */
export function onDemandScript(file: string, key: string): { load: () => unknown; prepare: () => void } {
    const run = (): void => (globalThis as unknown as { importScripts: (file: string) => void }).importScripts(file)
    return {
        load: () => {
            const scope = globalThis as unknown as Record<string, unknown>
            if (!scope[key]) run()
            const result = scope[key]
            if (!result) throw new Error(`${file} is not available`)
            return result
        },
        /** Chrome only permits newly imported classic scripts during installation; register synchronously. */
        prepare: () => { self.addEventListener('install', run) },
    }
}
