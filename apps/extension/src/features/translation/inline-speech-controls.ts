import type { InlineSpeechAnchor, InlineSpeechDocument } from '@limid/core/speech'

/** Render-only projection. Task ownership and synthesis stay with the calling surface. */
export interface InlineSpeechControls {
    document: InlineSpeechDocument
    disabled: boolean
    activeId?: string | undefined
    onToggle(anchor: InlineSpeechAnchor): void
    onUnavailable?(): void
}
