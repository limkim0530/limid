import { PageSelect } from '../../ui/page-controls/PageSelect'
import { MAX_VOCABULARY_GENERATION_WORDS } from '@limid/contracts/vocabulary-generation-limits'
import type { AutoTargets } from '@limid/contracts'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'
import { failureText } from '../../i18n/describe-error'
import { languageOptions } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { displayActionName } from '../../i18n/action-names'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { CloseIcon, RefreshIcon } from '../../ui/icons'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { RecordIcon } from '../workbench/RecordIcon'
import { useVocabularyGeneration, type VocabularyGenerationSelection } from './use-vocabulary-generation'

export interface VocabularyGenerationProps {
    client: VocabularyClient
    actions: { id: string; name: string }[]
    providerName: string | undefined
    modelId: string | undefined
    disabled: boolean
    getDefaults: () => { sourceLanguage: string; targetLanguage: string; autoTargets?: AutoTargets | undefined }
    onGenerate: (selection: VocabularyGenerationSelection) => boolean
    onInvalidate: () => void
    onOpenSettings: () => void
    onOpenWorkspace: () => void
    onActiveChange?: (active: boolean) => boolean
}

export function VocabularyGeneration(props: VocabularyGenerationProps) {
    const common = useMessages(commonMessages)
    const t = useMessages(sidepanelMessages)
    const latest = useRef(props)
    latest.current = props
    const generation = useVocabularyGeneration({ client: props.client, getDefaults: props.getDefaults, onInvalidate: props.onInvalidate })
    const { view } = generation
    const trigger = useRef<HTMLButtonElement>(null)
    const region = useRef<HTMLElement>(null)
    const heading = useRef<HTMLHeadingElement>(null)
    const focusOpen = useRef(false)
    const focusReturn = useRef(false)
    const modeName = useId()
    const languages = useMemo(() => languageOptions(common.locale), [common.locale])
    useLayoutEffect(() => { latest.current.onActiveChange?.(false) }, [props.client])
    useLayoutEffect(() => {
        if (view && focusOpen.current) {
            focusOpen.current = false
            if (document.activeElement === trigger.current || document.activeElement === document.body) heading.current?.focus()
        }
        if (!view && focusReturn.current) {
            focusReturn.current = false
            if (document.activeElement === document.body) trigger.current?.focus()
        }
    }, [view])
    const open = (): void => {
        if (latest.current.onActiveChange?.(true) === false) return
        focusOpen.current = document.activeElement === trigger.current
        generation.open()
    }
    const close = (): void => {
        const restoreFocus = document.activeElement === document.body || region.current?.contains(document.activeElement)
        focusReturn.current = !!restoreFocus
        generation.close()
        latest.current.onActiveChange?.(false)
    }
    const action = view && props.actions.find(item => item.id === view.mode)
    const selection = generation.capture()
    const submit = (): void => {
        const current = latest.current
        if (!selection?.current() || current.onGenerate !== props.onGenerate || current.client !== props.client
            || current.disabled || !current.actions.some(item => item.id === selection.actionId)) return
        current.onGenerate(selection)
    }
    return <div className="generation-entry">
        <button ref={trigger} type="button" className="quiet small generation-trigger" hidden={!!view} aria-expanded={!!view} aria-controls={view ? 'generation-preview' : undefined} onClick={view ? close : open}><RecordIcon name="write" />{t.t('generation.open')}</button>
        {view ? <section ref={region} id="generation-preview" className="vocabulary-generation stack" aria-labelledby="generation-heading" aria-busy={view.phase === 'loading'} onKeyDown={event => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            event.preventDefault()
            close()
        }}>
            <div className="section-heading"><h3 ref={heading} id="generation-heading" tabIndex={-1}>{t.t('generation.title')}</h3><button type="button" className="quiet small generation-close" onClick={close}><CloseIcon />{t.t('generation.close')}</button></div>
            <div className="generation-fields">
                <div className="field"><span>{t.t('generation.mode')}</span><SegmentedControl name={modeName} label={t.t('generation.mode')} value={view.mode}
                    options={[{ value: 'big-bang', label: t.t('generation.story') }, { value: 'make-sentences', label: t.t('generation.sentences') }]} onChange={value => generation.mode(value)} /></div>
                <label className="field">{t.t('generation.language')}<PageSelect label={t.t('generation.language')} value={view.targetLanguage}
                    scope={[props.client, view.mode]}
                    onChange={selectedValue => generation.language(selectedValue)}
                    options={languages.map(([id, name]) => ({ value: id, label: name }))} /></label>
            </div>
            {view.stale ? <p className="notice" role="status">{t.t('generation.stale')}</p> : null}
            {view.phase === 'loading' ? <p className="hint" role="status">{t.t('generation.loading')}</p> : null}
            {view.phase === 'cancelled' && !view.stale ? <p className="hint" role="status">{t.t('generation.cancelled')}</p> : null}
            {view.phase === 'failed' ? <div className="alert" role="alert">{failureText(view.error, common, t.t('generation.failed'))}</div> : null}
            {view.loaded && !view.items.length ? <div className="empty-inline"><p>{t.t('generation.empty')}</p><button type="button" onClick={props.onOpenWorkspace}>{t.t('generation.collect')}</button></div> : null}
            {view.items.length ? <ul className="generation-words" aria-label={t.t('generation.ranking')}>
                {view.items.map(item => <li key={item.id}><label className="generation-word"><input type="checkbox" checked={view.selected.has(item.id)} disabled={view.phase === 'loading'} onChange={event => generation.toggle(item.id, event.target.checked)} /><span className="generation-copy"><span className="generation-term">{item.term}</span><span className="hint">{t.t('generation.reviews', { count: item.reviewCount })}</span></span></label></li>)}
            </ul> : null}
            <p className="hint" role="status">{t.t('generation.selected', { count: view.selected.size, limit: MAX_VOCABULARY_GENERATION_WORDS })}{view.loaded && view.items.length > 0 && !view.selected.size ? ` ${t.t('generation.choose')}` : ''}</p>
            <p className="generation-provider hint">{props.providerName && props.modelId ? t.t('generation.provider', { provider: props.providerName, model: props.modelId }) : t.t('generation.noProvider')}</p>
            {action ? <p className="hint">{t.t('generation.action', { name: displayActionName(action, t.locale) })}</p> : <div className="notice" role="status"><p>{t.t('generation.missing')}</p><button type="button" className="small" onClick={props.onOpenSettings}>{common.t('action.openSettings')}</button></div>}
            <p className="hint">{t.t('generation.scope')}</p>
            {props.disabled ? <p className="hint">{t.t('generation.unavailable')}</p> : null}
            <div className="row generation-actions">
                {view.phase === 'loading' ? <button type="button" onClick={() => generation.cancel()}>{t.t('generation.cancel')}</button> : <button type="button" onClick={() => void generation.refresh()}><RefreshIcon />{t.t('generation.refresh')}</button>}
                <button className="primary generation-run" type="button" disabled={props.disabled || !action || !view.loaded || !view.selected.size || view.phase === 'loading'} onClick={submit}><RecordIcon name="write" />{t.t('generation.generate')}</button>
            </div>
        </section> : null}
    </div>
}
