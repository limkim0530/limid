import type { SettingsProjectionV1 } from '@limid/contracts'
import type { RefObject } from 'react'
import { displayActionName } from '../../i18n/action-names'
import { quickMessages } from '../../i18n/messages/quick'
import { useMessages } from '../../i18n/react'
import { CardMenu } from '../../ui/CardMenu'
import { CheckIcon, EyeIcon } from '../../ui/icons'

interface QuickActionMenuProps {
    trigger: RefObject<HTMLButtonElement | null>
    open: boolean
    disabled: boolean
    actions: SettingsProjectionV1['actions']
    selected: string
    recorded: SettingsProjectionV1['pageAction']
    lookup: boolean
    preview: boolean
    pageCommand: ((event: MouseEvent) => void) | false | undefined
    onOpen: (open: boolean) => void
    onChoose: (id: string) => void
}

/** A disclosure with ordinary Tab order. Opening it never prepares page context. */
export function QuickActionMenu({ trigger, open, disabled, actions, selected, recorded, lookup, preview, pageCommand, onOpen, onChoose }: QuickActionMenuProps) {
    const quick = useMessages(quickMessages)
    const action = actions.find(item => item.id === selected)
    const current = recorded?.id === selected ? recorded : action
    const name = lookup ? quick.t('lookup.title') : displayActionName(current ?? { id: selected, name: selected }, quick.locale)
    const title = quick.t('card.action') + ' · ' + name
    const close = (): void => { onOpen(false); trigger.current?.focus() }

    if (preview) return <strong className="ai-card__preview-title">{quick.t('lookup.page')}</strong>
    return <CardMenu trigger={trigger} className="ai-card__action" buttonClassName="ai-card__picker" open={open} disabled={disabled || !actions.length && pageCommand === undefined}
        value={selected} label={quick.t('card.action')} title={title} text={name} onOpen={onOpen}>
        {!action && current ? <button className="ai-btn" type="button" disabled aria-current="true">{name}<CheckIcon /></button> : null}
        {actions.map(item => {
            const chosen = item.id === selected && !lookup
            const label = lookup && item.id === 'translate' ? quick.t('lookup.full') : chosen ? name : displayActionName(item, quick.locale)
            return <button key={item.id} type="button" className="ai-btn" data-value={item.id} aria-current={chosen} disabled={disabled}
                onClick={() => { close(); if (!chosen) onChoose(item.id) }}>{label}{chosen ? <CheckIcon /> : null}</button>
        })}
        {pageCommand !== undefined ? <>
            {actions.length || current ? <hr /> : null}
            <button type="button" className="ai-btn" disabled={!pageCommand} onClick={event => {
                if (!event.isTrusted || !pageCommand) return
                pageCommand(event.nativeEvent)
                onOpen(false)
            }}>{quick.t('lookup.page')}<EyeIcon /></button>
        </> : null}
    </CardMenu>
}
