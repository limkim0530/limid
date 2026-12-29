import { useRef } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import type { ContextualLookupUiContext } from './contextual-lookup-ui-api'
import { useContextualLookupUi } from './use-contextual-lookup-ui'

/** React owns the slot; the optional UI owns only its contents. */
export function ResultSelectionControls({ options }: { options: Extract<ContextualLookupUiContext, { mode: 'result' }> | undefined }) {
    const slot = useRef<HTMLDivElement>(null)
    const ui = useContextualLookupUi(options, slot)
    return <div className="result-selection-slot"><div ref={slot} />{options && ui.phase > 1 ?
        <button type="button" className="ai-btn small" onClick={ui.retry}>{commonMessages[options.locale]['selection.controls.unavailable']}</button> : null}</div>
}
