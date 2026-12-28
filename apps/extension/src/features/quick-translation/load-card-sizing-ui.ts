import { quickMessages } from '../../i18n/messages/quick'
import { timedUiLoader } from '../markdown/renderers/load-renderer'
import { CARD_SIZING_UI_KEY, type CardSizingContext, type CardSizingUiApi, type CardSizingUiHandle } from './card-sizing-ui-api'

const load = timedUiLoader<CardSizingUiApi>(CARD_SIZING_UI_KEY, '/card-sizing-ui.js')

/** Stable slot ownership also rejects a late import after removal or replacement. */
export function connectCardSizing(context: CardSizingContext) {
    let slot: HTMLElement | null = null, mounted: CardSizingUiHandle | undefined, button: HTMLButtonElement | undefined, failed = true
    const update = (): void => {
        mounted?.update()
        if (!button) return
        const { locale, active } = context.current()
        button.disabled = !failed || !active
        button.textContent = quickMessages[locale][failed ? 'card.resizeFailed' : 'card.resizeLoading']
    }
    const attach = (next: HTMLElement | null): void => {
        if (slot === next) return
        mounted?.dispose(); mounted = undefined; button?.remove(); button = undefined; slot = next
        if (!next) return
        const placeholder = document.createElement('button')
        button = placeholder; placeholder.type = 'button'; placeholder.className = 'ai-btn'
        const start = (): void => {
            failed = false; update()
            void load().then(api => {
                if (button !== placeholder) return
                mounted = api.mount(next, context); button = undefined
            }).catch(() => {
                if (button !== placeholder) return
                // The first load takes no room in the card; a retry keeps the pressed button.
                if (!placeholder.isConnected) next.append(placeholder)
                failed = true; update()
            })
        }
        placeholder.onclick = start
        start()
    }
    return { attach, update, dismiss: () => mounted?.dismiss() }
}
