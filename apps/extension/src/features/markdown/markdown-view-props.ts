import type { InlineSpeechControls } from '../translation/inline-speech-controls'

export interface MarkdownViewProps {
    text: string
    /** Pure display adoption; never changes translation ownership. */
    current?: (() => boolean) | undefined
    /** Expensive rendering only runs on completed results. */
    enhance?: boolean
    wordHover?: boolean
    controls?: InlineSpeechControls | undefined
}
