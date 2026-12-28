import type { InlineSpeechAnchor, InlineSpeechDocument } from '@limid/core/speech'
import type { ReactNode } from 'react'

/** Render-only projection. Task ownership and synthesis stay with the calling surface. */
export interface InlineSpeechControls {
    document: InlineSpeechDocument
    disabled: boolean
    activeId?: string | undefined
    onToggle(anchor: InlineSpeechAnchor): void
    onUnavailable?(): void
    renderIcon?: ((active: boolean) => ReactNode) | undefined
}
