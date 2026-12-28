/**
 * Incremental Server-Sent Events parser over a byte stream.
 *
 * - `TextDecoder` with `stream: true` keeps UTF-8 state across chunks, so a
 *   multi-byte character split between reads is decoded correctly.
 * - Handles several events per chunk and one event across several chunks.
 * - Ignores comment lines (`:`) and blank keep-alives.
 * - Joins multi-line `data:` fields with `\n` per the SSE spec.
 */
export interface SseEvent {
    event?: string
    data: string
}

export async function* parseSseStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent, void, undefined> {
    const reader = stream.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let dataLines: string[] = []
    let eventName: string | undefined

    const flush = (): SseEvent | undefined => {
        if (dataLines.length === 0) {
            eventName = undefined
            return undefined
        }
        const event: SseEvent = { data: dataLines.join('\n') }
        if (eventName !== undefined) {
            event.event = eventName
        }
        dataLines = []
        eventName = undefined
        return event
    }

    const consumeLine = (line: string): SseEvent | undefined => {
        if (line.length === 0) {
            return flush()
        }
        if (line.startsWith(':')) {
            return undefined
        }
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        let value = colon === -1 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) {
            value = value.slice(1)
        }
        if (field === 'data') {
            dataLines.push(value)
        } else if (field === 'event') {
            eventName = value
        }
        // id / retry are irrelevant for a one-shot completion stream.
        return undefined
    }

    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) {
                break
            }
            buffer += decoder.decode(value, { stream: true })
            let newline = buffer.indexOf('\n')
            while (newline !== -1) {
                let line = buffer.slice(0, newline)
                if (line.endsWith('\r')) {
                    line = line.slice(0, -1)
                }
                buffer = buffer.slice(newline + 1)
                const event = consumeLine(line)
                if (event) {
                    yield event
                }
                newline = buffer.indexOf('\n')
            }
        }
        buffer += decoder.decode()
        if (buffer.length > 0) {
            const event = consumeLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer)
            if (event) {
                yield event
            }
        }
        const trailing = flush()
        if (trailing) {
            yield trailing
        }
    } finally {
        reader.releaseLock()
    }
}
