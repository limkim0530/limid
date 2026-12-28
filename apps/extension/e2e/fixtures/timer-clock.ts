import type { Frame, Page, Worker } from '@playwright/test'
import { withKernelWorld } from './frame-context'

export function timerClockSource(delays?: readonly number[]): string {
    return `(() => {
        if (globalThis.__testTimerClock) throw new Error('A timer clock is already installed');
        const timeout = globalThis.setTimeout, clear = globalThis.clearTimeout, tasks = new Map(), delays = ${JSON.stringify(delays ?? null)};
        let now = 0, sequence = 1000000000;
        globalThis.setTimeout = (callback, delay = 0, ...args) => {
            if (typeof callback !== 'function' || delays && !delays.includes(delay)) return timeout(callback, delay, ...args);
            const id = ++sequence; tasks.set(id, { due: now + Math.max(0, Number(delay) || 0), callback, args }); return id;
        };
        globalThis.clearTimeout = id => { if (!tasks.delete(id)) clear(id); };
        globalThis.__testTimerClock = {
            pending() { return [...tasks.values()].map(task => ({ remaining:task.due-now })); },
            async runFor(ms) {
                const target = now + ms; let count = 0;
                for (;;) {
                    const next = [...tasks].filter(([,task]) => task.due <= target).sort((a,b) => a[1].due-b[1].due || a[0]-b[0])[0];
                    if (!next) break;
                    if (++count > 10000) throw new Error('Controlled timer did not settle');
                    const [id, task] = next; now = task.due; tasks.delete(id); task.callback(...task.args); await Promise.resolve();
                }
                now = target;
            },
            dispose() { tasks.clear(); globalThis.setTimeout = timeout; globalThis.clearTimeout = clear; delete globalThis.__testTimerClock; }
        };
    })()`
}

/** Controls real callbacks in the exact extension document/world; DOM input and rAF stay native. */
export async function timerClock(page: Page, extensionId: string, options: { frame?: Frame; delays?: readonly number[]; frames?: boolean; installed?: boolean } = {}) {
    const frame = options.frame ?? page.mainFrame()
    const evaluate = (expression: string) => withKernelWorld(page, frame, extensionId, async (inspector, contextId) => {
        const result = await inspector.send('Runtime.evaluate', { contextId, expression, returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) throw new Error('Controlled timer evaluation failed: ' + result.exceptionDetails.text)
        return result.result.value as unknown
    })
    if (options.installed) {
        if (!await evaluate('Boolean(globalThis.__testTimerClock)')) throw new Error('Expected an installed timer clock')
    } else await evaluate(timerClockSource(options.delays))
    return {
        async runFor(ms: number): Promise<void> {
            if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid controlled timer advance')
            if (options.frames) await frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
            await evaluate(`globalThis.__testTimerClock.runFor(${ms})`)
        },
        pending: async () => await evaluate('globalThis.__testTimerClock.pending()') as { remaining: number }[],
        async dispose(): Promise<void> {
            if (page.isClosed() || frame.isDetached()) return
            await evaluate('globalThis.__testTimerClock?.dispose()')
        },
    }
}

export type TimerClock = Awaited<ReturnType<typeof timerClock>>

/** Bootstrap time is settled before the test starts its timed work. */
export async function freezePageClock(page: Page): Promise<void> {
    const start = new Date()
    await page.clock.install({ time: start })
    // A one-hour target cannot become past during the 60-second test budget.
    await page.clock.pauseAt(new Date(start.getTime() + 3_600_000))
    await page.clock.setSystemTime(new Date())
}

/** Provider/preview deadlines execute in the Worker, independently of a page clock. */
export async function workerTimerClock(worker: Worker, delays?: readonly number[]) {
    if (!worker.url().startsWith('chrome-extension://')) throw new Error('Expected this test extension Worker')
    let closed = false
    const onClose = () => { closed = true }
    worker.on('close', onClose)
    try { await worker.evaluate(timerClockSource(delays)) }
    catch (error) { worker.off('close', onClose); throw error }
    return {
        async runFor(ms: number): Promise<void> {
            if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid controlled Worker timer advance')
            await worker.evaluate(`globalThis.__testTimerClock.runFor(${ms})`)
        },
        async dispose(): Promise<void> {
            worker.off('close', onClose)
            if (!closed) await worker.evaluate('globalThis.__testTimerClock?.dispose()')
        },
    }
}
