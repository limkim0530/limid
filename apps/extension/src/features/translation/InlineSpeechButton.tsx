import type { InlineSpeechAnchor } from '@limid/core/speech'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'
import { SpeakerIcon, StopIcon } from '../../ui/icons'
import type { InlineSpeechControls } from './inline-speech-controls'

export function InlineSpeechButton({ anchor, controls }: { anchor: InlineSpeechAnchor; controls: InlineSpeechControls }) {
    const common = useMessages(commonMessages)
    const active = controls.activeId === anchor.id
    const preview = Array.from(anchor.text)
    const text = preview.length > 80 ? preview.slice(0, 80).join('') + '…' : anchor.text
    const key = anchor.kind === 'word' ? (active ? 'speech.stopWord' : 'speech.readWord') : (active ? 'speech.stopExample' : 'speech.readExample')
    const label = common.t(key, { word: anchor.text, n: anchor.ordinal ?? 0, text })
    return <button type="button" className="inline-speech" disabled={controls.disabled} aria-label={label} title={common.t(key, { word: anchor.text, n: anchor.ordinal ?? 0, text: anchor.text })} aria-pressed={active}
        onPointerDown={(event) => { event.preventDefault(); event.stopPropagation() }} onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => { event.stopPropagation(); controls.onToggle(anchor) }}>
        {controls.renderIcon ? controls.renderIcon(active) : active ? <StopIcon /> : <SpeakerIcon />}
    </button>
}
