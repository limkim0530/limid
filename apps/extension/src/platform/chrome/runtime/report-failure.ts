import type { InterfaceFailure } from '@limid/contracts/diagnostics'
import { failureTrace } from '../../failure-trace'

/** Hands an unexpected error of an interface to the worker's diagnostics. Development builds also print it. */
export function createFailureReport(page: InterfaceFailure['payload']['page'], send: (message: InterfaceFailure) => Promise<unknown> = (message) => chrome.runtime.sendMessage(message)): (error: unknown) => void {
    return (error) => {
        if (import.meta.env.DEV) console.error(`[${page}]`, error)
        // In a page that outlived an update of the extension, `chrome.runtime` throws at once.
        void Promise.resolve().then(() => send({ version: 1, type: 'diagnostics.interface-failed', payload: { page, trace: failureTrace(error).slice(0, 300) } })).catch(() => undefined)
    }
}

/** Errors that no boundary catches: event handlers and forgotten promises. */
export function watchFailures(target: Pick<EventTarget, 'addEventListener'>, report: (error: unknown) => void): void {
    // Without an error object it is a notice of the browser, such as a skipped resize observation.
    target.addEventListener('error', (event) => { if ((event as ErrorEvent).error) report((event as ErrorEvent).error) })
    target.addEventListener('unhandledrejection', (event) => report((event as PromiseRejectionEvent).reason))
}
