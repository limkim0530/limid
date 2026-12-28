import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'
import type { PageModel } from './page-model'

/**
 * Names the site's own model; sites without one show nothing. Last in the card's body:
 * messages and the selection bar concern the text itself, so they stay next to it.
 */
export function PageModelNote({ model }: { model: PageModel | undefined }) {
    const t = useMessages(commonMessages)
    if (!model) return null
    const text = t.t('status.siteModel', { provider: model.providerName, model: model.modelId })
    return <p className="ai-card__muted ai-card__site-model" title={text}>{text}</p>
}
