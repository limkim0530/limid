/**
 * The kind of an unexpected error and where in the packaged scripts it happened.
 * Its message is left out: it may quote the user's text.
 */
export function failureTrace(error: unknown): string {
    if (!(error instanceof Error)) return typeof error
    const places = [...(error.stack ?? '').matchAll(/^ +at .*chrome-extension:\/\/.*\/([\w.-]+:\d+:\d+)\)?$/gm)]
    return [error.name, ...places.slice(0, 4).map(([, place]) => place)].join(',')
}
