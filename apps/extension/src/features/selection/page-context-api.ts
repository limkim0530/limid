/** Isolated, memory-only capability. Never an IPC or persisted format. */
export interface PageContextData {
    text: string
    contextualLookup: { start: number; end: number }
}
export type PageContextFailure = 'unavailable' | 'changed' | 'too-large' | 'no-context'
export interface PageContextPreparation extends PageContextData {
    readonly text: string
    readonly contextualLookup: { start: number; end: number }
    readonly kind: 'page' | 'control'
    current(): boolean
    confirm(): PageContextData | PageContextFailure
    cancel(): void
}
export interface PageContextSource {
    prepare(invalidated?: () => void): PageContextPreparation | PageContextFailure
    revoke(): void
}
