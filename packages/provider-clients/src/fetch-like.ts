/**
 * Injected fetch. Provider clients never touch a global; the extension passes
 * `globalThis.fetch.bind(globalThis)` and tests pass a fake.
 */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = Record<string, JsonValue>
