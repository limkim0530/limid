/** Stable owner objects and identity tuples; presentation wrappers are not owners. */
export function sameControlScope(left: unknown, right: unknown): boolean {
    return Array.isArray(left) && Array.isArray(right)
        ? left.length === right.length && left.every((item, index) => sameControlScope(item, right[index])) : Object.is(left, right)
}
export function captureControlScope(scope: unknown): unknown { return Array.isArray(scope) ? scope.map(captureControlScope) : scope }
