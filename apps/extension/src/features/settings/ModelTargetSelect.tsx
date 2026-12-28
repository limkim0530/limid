import type { ProviderSettings } from '@limid/contracts'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { PageSelect } from '../../ui/page-controls/PageSelect'
import { useGeneralSection } from './general-section-context'

export interface ModelTarget { providerId: string; modelId: string }
export type ModelProvider = Pick<ProviderSettings, 'id' | 'name'> & { models: readonly { id: string }[] }

/** The provider and model still exist in this draft. */
export function hasTarget(providers: readonly ModelProvider[], target: ModelTarget): boolean {
    return providers.some(provider => provider.id === target.providerId && provider.models.some(model => model.id === target.modelId))
}

/** "Provider / model", with an entry for none where that means something. A deleted choice stays listed until the user replaces it. */
export function ModelTargetSelect({ id, value, providers, none, placeholder, disabled, scope, describedBy, label, optionLabel = text => text, onChange }: {
    id?: string
    label: string
    value: ModelTarget | undefined
    providers: readonly ModelProvider[]
    /** What it means to choose no model here; left out where a model is required. */
    none?: string
    /** Shown until a model is chosen, but not offered as a choice. */
    placeholder?: string
    disabled: boolean
    scope?: string
    describedBy?: string | undefined
    optionLabel?: (label: string, target: ModelTarget) => string
    onChange: (target: ModelTarget | undefined) => void
}) {
    const t = useMessages(optionsMessages)
    const section = useGeneralSection()
    const key = (target: ModelTarget): string => JSON.stringify([target.providerId, target.modelId])
    const pairs = providers.flatMap(provider => provider.models.map(model => {
        const target = { providerId: provider.id, modelId: model.id }
        return { target, value: key(target), label: optionLabel(`${provider.name || t.t('providers.unnamed')} / ${model.id}`, target) }
    }))
    return <PageSelect {...(id ? { id } : {})} label={label} value={value ? key(value) : ''} disabled={disabled} scope={[section.identity, scope]} canStart={() => section.canStart()}
        {...(describedBy ? { describedBy } : {})} {...(placeholder ? { placeholder } : {})}
        onChange={selected => {
            if (!section.canStart()) return
            const target = pairs.find(pair => pair.value === selected)?.target
            if (target || selected === '') onChange(target)
        }}
        options={[
            ...(none === undefined ? [] : [{ value: '', label: none }]),
            ...(value && !hasTarget(providers, value) ? [{ value: key(value), label: t.t('sites.modelMissing', { model: value.modelId }) }] : []),
            ...pairs,
        ]} />
}
