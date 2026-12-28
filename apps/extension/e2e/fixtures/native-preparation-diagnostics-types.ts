/** E2E-only leaves. No product, storage or Contracts dependencies. */
export const preparationPhases = ['start', 'bring-to-front-start', 'bring-to-front-complete', 'control-click-start', 'control-click-complete', 'focus-check-start', 'focus-check-complete', 'keyboard-selection-start', 'keyboard-selection-complete', 'card-open-start', 'card-open-complete', 'action-change-start', 'action-change-complete', 'second-request-confirmed', 'completed-confirmed', 'back-start', 'back-complete', 'forward-ready', 'body-scroll-complete', 'tab-away-start', 'tab-away-complete', 'tab-return-start', 'tab-return-complete', 'writeback-start', 'writeback-complete', 'undo-start', 'undo-complete', 'invariants-confirmed', 'end'] as const
export type PreparationPhase = typeof preparationPhases[number]
export interface PreparationMarker { mark(phase: PreparationPhase): void }
export type PreparationCase = 'control-search' | 'control-textarea' | 'cached-unpinned' | 'cached-pinned'
export type PreparationStatus = 'observing' | 'collected' | 'replaced' | 'detached' | 'closed' | 'unavailable'
export interface PreparationTimeline<T> { events: T[]; dropped: number; firstSeq: number | null; lastSeq: number | null }
export interface PreparationNode { id: number | null; tag: string; fixtureId: string | null; inputType: string | null }
export interface PreparationControl { node: PreparationNode; connected: boolean; start: number | null; end: number | null; direction: string | null }
export interface PreparationSelection { length: number; rangeCount: number; collapsed: boolean; anchor: PreparationNode; focus: PreparationNode; anchorOffset: number; focusOffset: number }
export interface PreparationUI {
    card: PreparationNode; body: PreparationNode; status: string | null; action: string | null; backDisabled: boolean | null; forwardDisabled: boolean | null; bodyScrollTop: number | null
    taskIdentity: { status: 'unavailable'; reason: 'no-public-task-projection' }; stackIdentity: { status: 'unavailable'; reason: 'no-public-stack-projection' }
}
export interface PreparationViewport { width: number; height: number; scrollX: number; scrollY: number; visual: { width: number; height: number; offsetLeft: number; offsetTop: number; scale: number } | null }
export interface PreparationState { now: number; focused: boolean; visibility: string; activeElement: PreparationNode; deepActiveElement: PreparationNode; control: PreparationControl | null; selection: PreparationSelection }
export interface PreparationSnapshot extends PreparationState {
    rootConnected: boolean; viewport: PreparationViewport; rects: { x: number; y: number; width: number; height: number }[]; controlVisible: boolean | null; ui: PreparationUI
    presentation: { navigatorLanguage: string; preferredColorScheme: 'light' | 'dark'; documentLanguage: string | null; productLanguage: string | null; productTheme: string | null }
}
export interface PreparationEvent extends PreparationState {
    seq: number; type: string; eventTimeStamp: number | null; trusted: boolean | null; target: PreparationNode; modifiers: { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean } | null; ui: PreparationUI | null
}
export interface PreparationDocument {
    token: string; label: 'root' | 'target'; status: PreparationStatus; reason: string | null
    clock: { source: 'document-performance'; timeOrigin: number; eventTimeStampSource: 'event-timeStamp' }
    initial: PreparationSnapshot; final: PreparationSnapshot | null; timeline: PreparationTimeline<PreparationEvent>
}
export interface PreparationObserver {
    token: string; initial: PreparationDocument
    ownsDocument(token: string): boolean
    finish(token: string): PreparationDocument
    dispose(token: string): void
}
export interface PreparationIdentity { frameId: number; documentId: string; tabId: number; windowId: number }
export interface PreparationRequests { status: 'readable' | 'unavailable'; reason: string | null; total: number | null; records: { seq: number; completed: boolean; aborted: boolean }[]; omitted: number }
export interface PreparationReport {
    diagnosticVersion: 1; runId: string; testId: string; title: string; repeatEachIndex: number; case: PreparationCase; origin: 'natural' | 'controlled'
    git: { value: string | null; source: 'git-rev-parse'; reason: string | null }; browser: { value: string | null; source: 'playwright-browser'; reason: string | null }
    focusMode: { kind: 'playwright-context' | 'native-page-activity'; emulated: boolean; source: 'launchPersistentContext' | 'connectOverCDP-noDefaults' }
    presentation: { configured: { language: 'auto' | 'en' | 'zh-CN'; theme: 'system' | 'light' | 'dark' }; viewport: { width: number; height: number } | null }
    expected: { length: number; sha256: string; start: number; end: number }
    startedAt: string; endedAt: string; collectionMs: number; collectionStatus: 'complete' | 'partial'
    stageClock: { source: 'node-performance'; timeOrigin: number }; stages: PreparationTimeline<{ seq: number; phase: PreparationPhase; now: number; requests: PreparationRequests }>
    documents: { label: 'root' | 'target'; token: string; status: PreparationStatus; reason: string | null; observation: PreparationDocument | null
        nativeIdentity: { status: 'readable' | 'unavailable'; source: 'nativeFrameTarget-webNavigation' | 'not-requested'; value: PreparationIdentity | null; reason: string | null } }[]
    requests: { initial: PreparationRequests; final: PreparationRequests }
    nativeWindow: { status: 'readable' | 'unavailable'; reason: string | null; source: 'registered-owner-Inspect' | 'not-requested'; initial: PreparationWindow | null; final: PreparationWindow | null }
    outcome: { status: 'passed' | 'failed'; errorName: string | null; actionTimeoutMs: number | null; testDeadlineReached: boolean }
    screenshot: { path: string | null; reason: string | null }
    toolErrors: { stage: string; name: string; reason: string }[]; toolErrorsDropped: number; truncated: boolean
}
export interface PreparationWindow { pid: number; hwnd: number; foreground: boolean; iconic: boolean; profileVerified: boolean }
