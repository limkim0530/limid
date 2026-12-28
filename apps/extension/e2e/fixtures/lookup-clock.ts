import type { AutomaticSurface } from './automatic-contextual-lookup'
import { quickLookupWorld } from './quick-contextual-lookup'
import { AUTO_LOOKUP_DELAY } from '../../src/features/contextual-lookup/auto-lookup-controller'
import { timerClock } from './timer-clock'

/** Quick timers live in the extension world, beyond Playwright's page clock. */
export async function lookupClock(ui: Pick<AutomaticSurface, 'page' | 'surface'>, extensionId: string) {
    if (ui.surface === 'panel') {
        return timerClock(ui.page, extensionId, { delays: [AUTO_LOOKUP_DELAY] })
    }
    const world = await quickLookupWorld(ui.page, extensionId)
    await world.evaluate(`(() => {
        const timeout = globalThis.setTimeout, clear = globalThis.clearTimeout, tasks = new Map();
        let now = 0, sequence = 1000000000;
        globalThis.setTimeout = (callback, delay, ...args) => {
            if (delay !== ${AUTO_LOOKUP_DELAY} || typeof callback !== 'function') return timeout(callback, delay, ...args);
            const id = ++sequence; tasks.set(id, { due: now + delay, callback, args }); return id;
        };
        globalThis.clearTimeout = id => { if (!tasks.delete(id)) clear(id); };
        globalThis.__lookupClock = {
            runFor(ms) { now += ms; for (const [id, task] of [...tasks]) if (task.due <= now) { tasks.delete(id); task.callback(...task.args); } },
            dispose() { tasks.clear(); globalThis.setTimeout = timeout; globalThis.clearTimeout = clear; delete globalThis.__lookupClock; }
        };
    })()`)
    return {
        async runFor(ms: number): Promise<void> { await world.evaluate(`globalThis.__lookupClock.runFor(${ms})`) },
        async dispose() { try { await world.evaluate('globalThis.__lookupClock.dispose()') } finally { await world.dispose() } },
    }
}
