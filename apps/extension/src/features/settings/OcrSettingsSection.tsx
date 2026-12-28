import type { OcrSettings, ProviderSettings } from '@limid/contracts'
import { supportsImageInput, type ModelCatalogs } from '@limid/model-capabilities'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { PageSelect } from '../../ui/page-controls/PageSelect'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { useGeneralSection } from './general-section-context'
import { hasTarget, ModelTargetSelect, type ModelTarget } from './ModelTargetSelect'
import { SettingsRow } from './SettingsRow'

/** Options "Image recognition" section, part of the General draft: how to recognize, then what that needs. */
export function OcrSettingsSection({ value, providers, catalogs, disabled, onChange }: {
    value: OcrSettings; providers: readonly ProviderSettings[]; catalogs: ModelCatalogs; disabled: boolean; onChange: (value: OcrSettings) => void
}) {
    const t = useMessages(optionsMessages)
    const scope = useGeneralSection()
    const { model, useModel = false } = value
    const reads = ({ providerId, modelId }: ModelTarget): boolean | undefined => {
        const provider = providers.find(item => item.id === providerId)
        return provider && supportsImageInput(provider.protocol, modelId, catalogs)
    }
    // The model's support is only a hint: a gateway may serve another model under a known name, so every choice stays possible.
    const support = model && reads(model)
    const problem = support === true ? undefined
        : !model ? providers.some(provider => provider.models.length) ? 'issue.recognition-model-missing' : 'ocr.modelNoneConfigured'
        : !hasTarget(providers, model) ? 'ocr.modelMissing' : support === false ? 'ocr.modelUnsupported' : 'ocr.modelUnknown'
    const failure = problem === 'ocr.modelMissing' || problem === 'ocr.modelUnsupported'
    // The model stays chosen while this device recognizes. None is chosen for the user: it receives the pictures.
    const setMethod = (method: 'local' | 'model'): void => {
        const { useModel: _useModel, ...rest } = value
        onChange(method === 'model' ? { ...rest, useModel: true } : rest)
    }
    return <section className="ui-group" aria-labelledby="ocr-heading">
        <h3 id="ocr-heading" className="sr-only">{t.t('general.group.ocr')}</h3>
        <div className="ui-card">
            <SettingsRow label={t.t('ocr.method')} hint={t.t(useModel ? 'ocr.methodHint' : 'ocr.local')} hintId="ocr-method-hint">
                <SegmentedControl name="ocr-method" label={t.t('ocr.method')} describedBy="ocr-method-hint" value={useModel ? 'model' : 'local'} disabled={disabled} onChange={setMethod}
                    options={[{ value: 'local', label: t.t('ocr.methodLocal') }, { value: 'model', label: t.t('ocr.methodModel') }]} />
            </SettingsRow>
            {useModel ? <SettingsRow label={t.t('ocr.model')} htmlFor="settings-ocr-model"
                hint={problem ? failure ? <p id="ocr-model-problem" className="alert" role="status">{t.t(problem)}</p> : <span id="ocr-model-problem" role="status">{t.t(problem)}</span> : undefined}>
                <ModelTargetSelect id="settings-ocr-model" label={t.t('ocr.model')} value={model} providers={providers} placeholder={t.t('ocr.modelNone')} disabled={disabled} onChange={target => { if (target) onChange({ ...value, model: target }) }}
                    describedBy={problem && 'ocr-model-problem'} optionLabel={(label, target) => reads(target) === false ? t.t('ocr.modelNoImages', { model: label }) : label} />
            </SettingsRow> : <SettingsRow label={t.t('ocr.language')} hint={t.t('ocr.languageHint')} htmlFor="settings-ocr-language">
                <PageSelect id="settings-ocr-language" label={t.t('ocr.language')} value={value.language} disabled={disabled} scope={scope.identity} canStart={() => scope.canStart()}
                    onChange={language => onChange({ ...value, language: language === 'en' ? 'en' : 'zh-Hans+en' })}
                    options={[{ value: 'zh-Hans+en', label: t.t('ocr.languageMixed') }, { value: 'en', label: t.t('ocr.languageEnglish') }]} />
            </SettingsRow>}
        </div>
    </section>
}
