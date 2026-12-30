import type { QuickCardSettings, SelectionSettings } from '@limid/contracts'
import { optionsMessages } from '../../../i18n/messages/options'
import { useMessages } from '../../../i18n/react'
import { AUTO_OPEN_MAX_CODE_POINTS } from '../auto-open'
import { SettingsRow } from '../../settings/SettingsRow'
import { CheckboxSwitch } from '../../../ui/CheckboxSwitch'
import { SegmentedControl } from '../../../ui/SegmentedControl'

/**
 * Options "Selection and card" section: the switch for selections inside text fields and text areas, translate on
 * selection, the items in the context menu, and the card style, initial pin state and position, all part of the General draft. Lives under
 * `features/selection/options/` so the Content Kernel, which shares the rest of `features/selection`, never
 * bundles React or this copy.
 */
export function SelectionSettingsSection({ value, card, contextMenu, onChange, onCardChange, onContextMenuChange }: {
    value: SelectionSettings
    card: QuickCardSettings
    contextMenu: boolean
    onChange: (value: SelectionSettings) => void
    onCardChange: (card: QuickCardSettings) => void
    onContextMenuChange: (shown: boolean) => void
}) {
    const t = useMessages(optionsMessages)
    return (
        <section className="ui-group" aria-labelledby="selection-heading">
            <h3 id="selection-heading" className="sr-only">{t.t('selection.title')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('selection.inputControls')} hint={t.t('selection.hint')} htmlFor="selection-input-controls">
                    <CheckboxSwitch id="selection-input-controls" label={t.t('selection.inputControls')} checked={value.inputControls} onChange={inputControls => onChange({ ...value, inputControls })} />
                </SettingsRow>
                <SettingsRow label={t.t('selection.autoOpen')} hint={t.t('selection.autoOpenHint', { limit: new Intl.NumberFormat(t.locale).format(AUTO_OPEN_MAX_CODE_POINTS) })} htmlFor="selection-auto-open">
                    <CheckboxSwitch id="selection-auto-open" label={t.t('selection.autoOpen')} checked={value.autoOpen} onChange={autoOpen => onChange({ ...value, autoOpen })} />
                </SettingsRow>
                <SettingsRow label={t.t('selection.contextMenu')} hint={t.t('selection.contextMenuHint')} htmlFor="selection-context-menu">
                    <CheckboxSwitch id="selection-context-menu" label={t.t('selection.contextMenu')} checked={contextMenu} onChange={onContextMenuChange} />
                </SettingsRow>
                <SettingsRow label={t.t('selection.simpleMode')} hint={t.t('selection.layoutCompactHint')} htmlFor="selection-simple-mode">
                    <CheckboxSwitch id="selection-simple-mode" label={t.t('selection.simpleMode')} checked={card.layout === 'compact'}
                        onChange={checked => onCardChange({ ...card, layout: checked ? 'compact' : 'standard' })} />
                </SettingsRow>
                <SettingsRow label={t.t('selection.startPinned')} hint={t.t('selection.startPinnedHint')} htmlFor="selection-start-pinned">
                    <CheckboxSwitch id="selection-start-pinned" label={t.t('selection.startPinned')} checked={card.startPinned} onChange={startPinned => onCardChange({ ...card, startPinned })} />
                </SettingsRow>
                <SettingsRow label={t.t('selection.placement')} hint={t.t('selection.placementHint')}>
                    <SegmentedControl name="card-placement" label={t.t('selection.placement')} value={card.placement} options={[
                        { value: 'selection', label: t.t('selection.placementSelection') }, { value: 'remembered', label: t.t('selection.placementRemembered') },
                    ]} onChange={placement => onCardChange({ ...card, placement })} />
                </SettingsRow>
            </div>
        </section>
    )
}
