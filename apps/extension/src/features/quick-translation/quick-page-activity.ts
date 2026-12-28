export interface QuickPageActivity {
    getSnapshot: () => { active: boolean; epoch: number }
    subscribe: (listener: () => void) => () => void
    setActive: (active: boolean) => void
    close: () => void
}

/** A card's transient intent epoch. Task, Port, navigation and stored data are independent. */
export function createQuickPageActivity(active: boolean): QuickPageActivity {
    let snapshot = { active, epoch: 0 }
    let closed = false
    const listeners = new Set<() => void>()
    return {
        getSnapshot: () => snapshot,
        subscribe(listener) { if (closed) return () => undefined; listeners.add(listener); return () => { listeners.delete(listener) } },
        setActive(next) {
            if (closed || snapshot.active === next) return
            snapshot = { active: next, epoch: snapshot.epoch + (next ? 0 : 1) }
            for (const listener of [...listeners]) listener()
        },
        close() { if (closed) return; closed = true; snapshot = { active: false, epoch: snapshot.epoch + 1 }; listeners.clear() },
    }
}
