/** Shared across ports; regular translations never reserve a preview slot. */
export function createWordPreviewPool(limit = 4) {
    let active = 0
    return {
        get size(): number { return active },
        acquire(): (() => void) | undefined {
            if (active >= limit) return undefined
            active += 1
            let released = false
            return () => { if (!released) { released = true; active -= 1 } }
        },
    }
}
export type WordPreviewPool = ReturnType<typeof createWordPreviewPool>
export const wordPreviewPool = createWordPreviewPool()
