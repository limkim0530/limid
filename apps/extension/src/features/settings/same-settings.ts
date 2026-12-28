/**
 * Whether two drafts would be saved as the same settings. Settings are plain JSON, so an absent field equals an
 * `undefined` one and key order is ignored; list order still counts.
 */
export function sameSettings(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameSettings(item, right[index]))
    }
    const a = left as Record<string, unknown>, b = right as Record<string, unknown>
    return Object.keys({ ...a, ...b }).every(key => sameSettings(a[key], b[key]))
}
