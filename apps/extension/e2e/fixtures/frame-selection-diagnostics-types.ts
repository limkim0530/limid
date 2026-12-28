/** Test-only data. None of these types are a product message or storage schema. */
export type SelectionPhase = 'start' | 'scroll-start' | 'scroll-complete' | 'pointer-start'
    | 'pointer-complete' | 'selection-confirmed' | 'trigger-click-start' | 'card-visible' | 'end'
export interface SelectionDiagnosticMarker { mark: (phase: SelectionPhase) => void }
export type DiagnosticDocumentLabel = 'root' | 'blank'
export type DiagnosticDocumentStatus = 'observing' | 'collected' | 'replaced' | 'detached' | 'closed' | 'unavailable'
export interface DiagnosticNode { id: number | null; label: string }
export interface DiagnosticSelection {
    collapsed: boolean; length: number; rangeCount: number
    anchor: DiagnosticNode; anchorOffset: number; focus: DiagnosticNode; focusOffset: number
}
export interface DiagnosticViewport {
    scrollX: number; scrollY: number; width: number; height: number
    visual: { offsetLeft: number; offsetTop: number; width: number; height: number; scale: number } | null
}
export interface DiagnosticStyles {
    display: string; visibility: string; opacity: string; position: string
    left: string; top: string; width: string; height: string; transform: string
}
export interface DiagnosticHost {
    node: DiagnosticNode; connected: boolean; hidden: boolean; inline: DiagnosticStyles
}
export interface DiagnosticEvent {
    seq: number; now: number; eventTimeStamp: number | null; type: string; trusted: boolean | null; target: DiagnosticNode
    selection: DiagnosticSelection; viewport: DiagnosticViewport
    pointer: { x: number; y: number; button: number; buttons: number; detail: number } | null
    persisted: boolean | null; host: DiagnosticHost | null; attribute: 'style' | 'hidden' | null
}
export interface DiagnosticTimeline<T> {
    events: T[]; dropped: number; firstSeq: number | null; lastSeq: number | null
}
export interface DiagnosticRect { x: number; y: number; width: number; height: number }
export interface DiagnosticSnapshot {
    now: number; documentElementConnected: boolean; focused: boolean; visibility: string
    selection: DiagnosticSelection; viewport: DiagnosticViewport; rangeRects: DiagnosticRect[]
    targets: { node: DiagnosticNode; rect: DiagnosticRect }[]
    hosts: (DiagnosticHost & { rect: DiagnosticRect; computed: DiagnosticStyles })[]
}
export interface DiagnosticDocument {
    token: string; label: DiagnosticDocumentLabel; status: DiagnosticDocumentStatus; missingReason: string | null
    clock: { source: 'document-performance'; timeOrigin: number; eventTimeStampSource: 'event-timeStamp' }
    initial: DiagnosticSnapshot; final: DiagnosticSnapshot | null; timeline: DiagnosticTimeline<DiagnosticEvent>
}
export interface DiagnosticObserver {
    token: string; initial: DiagnosticDocument
    ownsDocument: (token: string) => boolean
    finish: (token: string) => DiagnosticDocument
    dispose: (token: string) => void
}
export interface DiagnosticKernelState {
    status: 'readable' | 'unavailable'; ready: boolean | null; enabled: boolean | null; reason: string | null
}
export interface DiagnosticKernelReader {
    metadata: { frameId: string; loaderId: string | null; contextId: number; contextUniqueId: string | null }
    initial: DiagnosticKernelState
    read: () => Promise<DiagnosticKernelState>
    /** Removes Node listeners synchronously, even when protocol detach cannot finish. */
    dispose: () => Promise<void>
}
export interface SelectionDiagnosticReport {
    diagnosticVersion: 1; runId: string; testId: string; title: string; repeatEachIndex: number
    origin: 'natural' | 'controlled'; git: string | null; browser: string | null
    fixture: { root: string; blank: 'inherited-parent' | 'about-blank' }
    presentation: { language: 'auto' | 'en' | 'zh-CN'; theme: 'system' | 'light' | 'dark'; viewport: { width: number; height: number } | null }
    startedAt: string; endedAt: string; collectionMs: number
    outcome: { status: 'passed' | 'failed'; errorName: string | null; actionTimeoutMs: number | null }
    stages: DiagnosticTimeline<{ seq: number; phase: SelectionPhase; now: number }>
    stageClock: { source: 'node-performance'; timeOrigin: number }
    expectedSelection: { length: number; sha256: string }
    documents: { label: DiagnosticDocumentLabel; status: DiagnosticDocumentStatus; missingReason: string | null; observation: DiagnosticDocument | null
        kernel: { metadata: DiagnosticKernelReader['metadata'] | null; initial: DiagnosticKernelState; final: DiagnosticKernelState } }[]
    screenshot: { path: string | null; missingReason: string | null }
    toolErrors: { stage: string; name: string; reason: string }[]
}
