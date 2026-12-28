import type { ServerResponse } from 'node:http'

export interface ReleaseStream {
    (): void
    /** Deliver exactly the next delta, then keep the stream held. */
    advance(): Promise<void>
}

export interface StreamHold {
    beforeResponse: boolean
    readonly wait: Promise<void>
    observedDelta(): void
    advance(): Promise<void>
    release(): void
}

const deferred = () => {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return { promise, resolve }
}

/** A slow client cannot lose a streaming state before its next real interaction. */
export function createStreamHold(beforeResponse: boolean, onRelease: () => void): StreamHold {
    let barrier = deferred(), released = false, deltas = 0
    const advances = new Map<number, { resolve(): void; reject(reason: Error): void }>()
    return {
        beforeResponse,
        get wait() { return barrier.promise },
        observedDelta() {
            deltas++
            const operation = advances.get(deltas)
            advances.delete(deltas)
            operation?.resolve()
        },
        async advance() {
            if (released) throw new Error('Cannot advance a released or disconnected stream')
            if (beforeResponse) throw new Error('Release a before-response hold before reading deltas')
            if (advances.size) throw new Error('A held delta advance is already pending')
            const next = new Promise<void>((resolve, reject) => advances.set(deltas + 1, { resolve, reject }))
            const previous = barrier
            barrier = deferred()
            previous.resolve()
            await next
        },
        release() {
            if (released) return
            released = true
            barrier.resolve()
            for (const operation of advances.values()) operation.reject(new Error('Stream closed before the requested delta'))
            advances.clear()
            onRelease()
        },
    }
}

/** Call for content deltas, leaving protocol setup/terminal frames unchanged. */
export async function writeHeldDelta(response: ServerResponse, record: { aborted: boolean }, chunk: string | Buffer, hold?: StreamHold): Promise<boolean> {
    if (record.aborted) return false
    response.write(chunk)
    hold?.observedDelta()
    if (hold && !hold.beforeResponse) await hold.wait
    return !record.aborted
}
