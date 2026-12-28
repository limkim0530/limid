import { PageSelect } from '../../ui/page-controls/PageSelect'
import { MAX_ACTIONS, type ActionSettings, type ProviderSettings } from '@limid/contracts'
import type { ModelCatalogs } from '@limid/model-capabilities'
import { useRef, useState, type DragEvent } from 'react'
import { displayActionName } from '../../i18n/action-names'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { canFocusSettingsTarget, useSettingsFocus } from '../settings/use-settings-focus'
import { ActionEditor } from './ActionEditor'
import { ChevronDownIcon, ChevronUpIcon, PlusIcon, RefreshIcon, TrashIcon } from '../../ui/icons'
import { GripIcon } from '../../ui/nav-icons'

interface ActionSettingsPageProps {
    actions: ActionSettings[]
    selected: ActionSettings | undefined
    providers: ProviderSettings[]
    catalogs: ModelCatalogs
    disabled: boolean
    scope?: unknown
    canStart?: (() => boolean) | undefined
    canRestore: boolean
    restoreSlotsNeeded: number
    onSelect: (id: string) => void
    onAdd: (trigger: HTMLButtonElement) => void
    onEdit: (action: ActionSettings) => void
    onRemove: (trigger: HTMLButtonElement) => void
    onRestore: () => void
    onMove: (id: string, destination: string) => void
}

export function ActionSettingsPage({ actions, selected, providers, catalogs, disabled, canRestore, restoreSlotsNeeded, onSelect, onAdd, onEdit, onRemove, onRestore, onMove, scope, canStart }: ActionSettingsPageProps) {
    const t = useMessages(optionsMessages)
    const [ordering, setOrdering] = useState(false)
    const toggle = useRef<HTMLButtonElement>(null)
    const dragAction = useRef<string | undefined>(undefined)
    /** The dragged action and the row it is over: releasing it there takes the place of that row. */
    const [drag, setDrag] = useState<{ id: string; over?: string }>()
    /** Accepts entering too: the browser asks then first, and shows the "not allowed" cursor for a moment when nobody answers. */
    const dragOver = (event: DragEvent, over: string): void => {
        const id = dragAction.current
        if (id === undefined) return
        event.preventDefault()
        if (drag?.over !== over) setDrag({ id, over })
    }
    const endDrag = (): void => { dragAction.current = undefined; setDrag(undefined) }
    const focus = useSettingsFocus(toggle)

    const moveWithButton = (id: string, destination: string | undefined, trigger: HTMLButtonElement): void => {
        if (!destination) return
        const attempt = focus.capture(trigger)
        const row = trigger.closest<HTMLElement>('[data-action-order-row]')
        onMove(id, destination)
        focus.complete(attempt, () => canFocusSettingsTarget(trigger) ? trigger : row)
    }

    return <section data-settings-panel="actions" aria-labelledby="settings-actions-heading">
        <div className="settings-title"><h2 id="settings-actions-heading" data-settings-heading="actions" tabIndex={-1}>{t.t('actions.title')}{ordering ? <span aria-hidden="true">{t.t('actions.orderSuffix')}</span> : null}</h2></div>
        <fieldset className="borderless stack settings-editor" disabled={disabled}>
            <div className="project-manager ui-card">
                <label className="field project-picker"><span className="sr-only">{t.t('actions.choose')}</span>
                    <PageSelect label={t.t('actions.choose')} data-settings-item-picker value={selected?.id ?? ''}
                        disabled={disabled} scope={scope} canStart={canStart}
                        onChange={onSelect}
                        options={actions.map(item => ({ value: item.id, label: displayActionName(item, t.locale) }))} />
                </label>
                <div className="project-actions"><button type="button" className="quiet" data-settings-add-item disabled={actions.length >= MAX_ACTIONS} onClick={event => onAdd(event.currentTarget)}><PlusIcon />{t.t('actions.add')}</button>
                <button ref={toggle} type="button" className="quiet" aria-expanded={ordering} aria-controls="action-order" onClick={() => { endDrag(); setOrdering(open => !open) }}>{t.t('actions.order')}</button></div>
            </div>
            <div className="ui-card action-order" id="action-order" hidden={!ordering} onKeyDown={event => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                endDrag()
                setOrdering(false)
                toggle.current?.focus()
            }}>
                {ordering ? <ol onDragLeave={event => {
                    if (drag?.over !== undefined && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag({ id: drag.id })
                }}>{actions.map((item, index) => {
                    const name = displayActionName(item, t.locale)
                    const from = drag?.over === item.id ? actions.findIndex(({ id }) => id === drag.id) : index
                    return <li data-action-order-row={item.id} key={item.id} tabIndex={-1} data-dragging={drag?.id === item.id || undefined}
                        data-drop={from === index ? undefined : from > index ? 'before' : 'after'}
                        onDragEnter={event => dragOver(event, item.id)} onDragOver={event => dragOver(event, item.id)}
                        onDrop={event => {
                            const dragged = dragAction.current
                            if (dragged === undefined) return
                            event.preventDefault()
                            endDrag()
                            onMove(dragged, item.id)
                        }}>
                        {/* For the mouse only: the buttons of the row do the same from the keyboard. */}
                        <span className="action-order-grip" aria-hidden="true" draggable={!disabled}
                            onDragStart={event => {
                                dragAction.current = item.id
                                event.dataTransfer.effectAllowed = 'move'
                                event.dataTransfer.setData('text/plain', item.id)
                                const row = event.currentTarget.closest('li') ?? event.currentTarget, { left, top } = row.getBoundingClientRect()
                                event.dataTransfer.setDragImage(row, event.clientX - left, event.clientY - top)
                            }}
                            onDragEnd={endDrag}><GripIcon /></span>
                        <span className="action-order-name">{name}</span>
                        <div className="sort-controls">
                            <button type="button" className="icon-button" aria-label={t.t('actions.moveUp', { name })} disabled={index === 0} onClick={event => moveWithButton(item.id, actions[index - 1]?.id, event.currentTarget)}><ChevronUpIcon /></button>
                            <button type="button" className="icon-button" aria-label={t.t('actions.moveDown', { name })} disabled={index === actions.length - 1} onClick={event => moveWithButton(item.id, actions[index + 1]?.id, event.currentTarget)}><ChevronDownIcon /></button>
                        </div>
                    </li>
                })}</ol> : null}
            </div>
            {selected ? <section className="stack" aria-label={t.t('actions.editor')}>
                <ActionEditor disabled={disabled} scope={scope} canStart={canStart} key={selected.id} action={selected} providers={providers} catalogs={catalogs} onChange={onEdit} />
                <div className="stack action-footer-group">
                    <div className="row action-footer">
                        <button type="button" disabled={!canRestore} onClick={onRestore}><RefreshIcon />{t.t('actions.restore')}</button>
                        <button type="button" className="quiet danger" disabled={selected.id === 'translate'} onClick={event => onRemove(event.currentTarget)}><TrashIcon />{t.t('actions.delete')}</button>
                    </div>
                    {restoreSlotsNeeded > 0 ? <p className="hint" role="status">{t.t('actions.restoreCapacity', { count: restoreSlotsNeeded })}</p> : null}
                    {selected.id === 'translate' ? <p className="hint">{t.t('actions.translateAlways')}</p> : null}
                </div>
            </section> : null}
        </fieldset>
    </section>
}
