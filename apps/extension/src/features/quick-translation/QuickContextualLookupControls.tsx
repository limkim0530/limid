import { useRef, type ReactNode } from 'react'
import { quickMessages } from '../../i18n/messages/quick'
import type { ContextualLookupUiContext } from '../contextual-lookup/contextual-lookup-ui-api'
import { useContextualLookupUi } from '../contextual-lookup/use-contextual-lookup-ui'
import { RefreshIcon } from '../../ui/icons'

/** A standard card keeps its source readable even while the optional script is unavailable. */
export function QuickContextualLookupControls({ options, originalTools }: {
    options: Extract<ContextualLookupUiContext, { mode: 'quick' }>
    originalTools: ReactNode
}) {
    const slot = useRef<HTMLDivElement>(null)
    const ui = useContextualLookupUi(options, slot)
    const messages = quickMessages[options.locale]
    return <section className="ai-card__controls">
        <div ref={slot} />
        {!ui.mounted ? <div className="ai-card__fallback">
            <p aria-label={messages['lookup.source']}>{options.view.text}</p>
        </div> : null}
        {originalTools}
        {!ui.mounted && ui.phase > 1 ? <button type="button" className="ai-btn small" onClick={ui.retry}><RefreshIcon />{messages[ui.phase === 3 ? 'lookup.controls.paused' : 'lookup.controls.unavailable']}</button> : null}
    </section>
}
