import { useState } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { ConsentClient } from '../../platform/chrome/runtime/consent-client'
import { useGeneralExit, useGeneralSection } from '../settings/general-section-context'
import { SettingsRow } from '../settings/SettingsRow'

/** Withdraws the agreement in two steps, like "Reset all settings". `ConsentGate` then replaces the page. */
export function ConsentSection({ client, unsaved }: { client: Pick<ConsentClient, 'set'>; unsaved: boolean }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const scope = useGeneralSection()
    const [state, setState] = useState<'idle' | 'confirm' | 'saving' | 'failed'>('idle')
    useGeneralExit(() => setState('idle'))
    const withdraw = async (): Promise<void> => {
        if (!scope.canStart()) return
        setState('saving')
        try { await client.set(false) } catch { setState('failed') }
    }
    return <div className="ui-card" onKeyDown={(event) => {
        if (event.key === 'Escape' && (state === 'confirm' || state === 'failed')) { event.preventDefault(); event.stopPropagation(); setState('idle') }
    }}>
        <SettingsRow label={t.t('privacy.consent')} hint={<>{t.t('privacy.consentHint')}{state !== 'idle' && unsaved ? <p role="status">{t.t('privacy.withdrawUnsaved')}</p> : null}</>}>
            {state === 'idle' ? <button type="button" className="quiet danger" onClick={() => { if (scope.canStart()) setState('confirm') }}>{t.t('privacy.withdraw')}</button>
                : <div className="row">
                    <button type="button" className="quiet danger" disabled={state === 'saving'} onClick={() => void withdraw()}>{t.t('privacy.withdrawNow')}</button>
                    <button type="button" disabled={state === 'saving'} onClick={() => setState('idle')}>{common.t('action.keep')}</button>
                </div>}
        </SettingsRow>
        {state === 'failed' ? <p className="alert card-alert" role="alert">{t.t('privacy.withdrawFailed')}</p> : null}
    </div>
}
