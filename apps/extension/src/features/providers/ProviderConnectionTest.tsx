import { PageSelect } from '../../ui/page-controls/PageSelect'
import type { ProviderSettings } from '@limid/contracts'
import type { RefObject } from 'react'
import { describeError } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { useProviderConnectionTest } from './use-provider-connection-test'
import { StopIcon } from '../../ui/icons'

interface ProviderConnectionTestProps {
    disabled?: boolean
    scope?: unknown
    canStart?: (() => boolean) | undefined
    probe: ReturnType<typeof useProviderConnectionTest>
    provider: ProviderSettings
    /** Position in `provider.models`: IDs may still be empty or repeated while editing. */
    modelIndex: number
    runButton: RefObject<HTMLButtonElement | null>
    onChooseModel: (index: number) => void
    onStop: (trigger: HTMLButtonElement) => void
}

export function ProviderConnectionTest({ probe, provider, modelIndex, runButton, onChooseModel, onStop, disabled = false, scope, canStart }: ProviderConnectionTestProps) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const { state } = probe
    return <section className="ui-group connection-test" aria-labelledby="connection-test-heading">
        <h3 id="connection-test-heading" className="ui-group-label">{t.t('test.title')}</h3>
        <div className="ui-card ui-card-padded stack">
            <div className="row test-controls">
                <label className="field test-model"><span className="sr-only">{t.t('test.model')}</span>
                    <PageSelect label={t.t('test.model')} value={String(modelIndex)}
                        disabled={disabled} scope={[scope, provider.id]} canStart={canStart}
                        onChange={value => onChooseModel(Number(value))}
                        options={provider.models.map((model, index) => ({ value: String(index), label: model.id || t.t('provider.newModel') }))} />
                </label>
                <button ref={runButton} type="button" disabled={probe.busy || !provider.models[modelIndex]?.id.trim()} onClick={() => probe.run()}>{t.t('test.run')}</button>
                {probe.busy ? <button type="button" onClick={event => onStop(event.currentTarget)}><StopIcon />{t.t('test.stop')}</button> : null}
            </div>
            <p className="hint">{t.t('test.hint')}</p>
            {state?.status === 'testing' ? <p role="status" className="hint">{t.t('test.testing')}</p> : null}
            {state?.status === 'invalid' ? <p className="alert" role="alert">{t.t('test.invalid')}</p> : null}
            {state?.status === 'completed' ? <p className="notice" role="status">{t.t('test.success')}</p> : null}
            {state?.status === 'failed' ? <p className="alert" role="alert" data-code={state.error.code}>{describeError(state.error, common).text}</p> : null}
            {state?.status === 'stopped' ? <p className="notice" role="status">{t.t('test.stopped')}</p> : null}
        </div>
    </section>
}
