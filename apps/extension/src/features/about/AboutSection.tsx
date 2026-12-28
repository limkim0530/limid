import { MAX_DIAGNOSTICS, type DiagnosticRecord } from '@limid/contracts/diagnostics'
import { useEffect, useId, useState } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { DiagnosticsClient } from '../../platform/chrome/runtime/diagnostics-client'
import { FEEDBACK_URL, PRIVACY_POLICY_URL } from '../../platform/project-links'
import { CheckIcon, CopyIcon } from '../../ui/icons'
import { useGeneralExit, useGeneralSection } from '../settings/general-section-context'
import { SettingsRow } from '../settings/SettingsRow'
import { diagnosticReport } from './diagnostic-report'

export interface AboutSectionProps { version: string; diagnostics: DiagnosticsClient }

/** Version, privacy policy and what to add to a report about a problem. */
export function AboutSection({ version, diagnostics }: AboutSectionProps) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const scope = useGeneralSection()
    const reportId = useId()
    const [records, setRecords] = useState<readonly DiagnosticRecord[]>([])
    const [unreadable, setUnreadable] = useState(false)
    const [shown, setShown] = useState(false)
    const [copy, setCopy] = useState<{ report: string; done: boolean }>()
    useGeneralExit(() => { setShown(false); setCopy(undefined) })
    useEffect(() => {
        let current = true
        const load = async (): Promise<void> => {
            try {
                const next = await diagnostics.load()
                if (current) { setRecords(next); setUnreadable(false) }
            } catch { if (current) setUnreadable(true) }
        }
        void load()
        const stop = diagnostics.subscribe(() => { void load() })
        return () => { current = false; stop() }
    }, [diagnostics])

    const report = diagnosticReport(records, { version, userAgent: navigator.userAgent, locale: t.locale })
    /** Says something about what is shown now, not about an earlier report. */
    const outcome = copy?.report === report ? copy : undefined
    const copyReport = async (): Promise<void> => {
        if (!scope.canStart()) return
        let done = true
        try { await navigator.clipboard.writeText(report) } catch { done = false }
        if (!scope.current()) return
        setCopy({ report, done })
        if (!done) setShown(true)
    }
    return <>
        <section className="ui-group" aria-labelledby="about-heading">
            <h3 id="about-heading" className="ui-group-label">Limid</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('about.version')}>{version}</SettingsRow>
                <SettingsRow label={t.t('about.privacy')} hint={t.t('about.privacyHint')}>
                    <a className="text-link" href={PRIVACY_POLICY_URL[t.locale]} target="_blank" rel="noreferrer">{t.t('about.readPolicy')}</a>
                </SettingsRow>
            </div>
        </section>
        <section className="ui-group" aria-labelledby="feedback-heading">
            <h3 id="feedback-heading" className="ui-group-label">{t.t('about.feedbackTitle')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('about.diagnostics')} hint={<>{t.t('about.diagnosticsHint', { max: MAX_DIAGNOSTICS })}<p>{unreadable ? t.t('about.diagnosticsUnreadable') : records.length ? t.t('about.diagnosticsCount', { count: records.length }) : t.t('about.diagnosticsNone')}</p></>}>
                    <div className="row">
                        <button type="button" className="quiet" aria-expanded={shown} aria-controls={reportId} onClick={() => { if (scope.canStart()) setShown(!shown) }}>{t.t(shown ? 'about.hide' : 'about.show')}</button>
                        <button type="button" onClick={() => void copyReport()}>{outcome?.done ? <CheckIcon /> : <CopyIcon />}{common.t(outcome?.done ? 'action.copied' : 'action.copy')}</button>
                    </div>
                    <span className="sr-only" role="status">{outcome?.done ? common.t('action.copied') : ''}</span>
                </SettingsRow>
                {outcome?.done === false ? <p className="alert card-alert" role="alert">{t.t('about.copyFailed')}</p> : null}
                <div id={reportId} className="diagnostic-report" hidden={!shown}><pre tabIndex={0} role="region" aria-label={t.t('about.diagnostics')}>{report}</pre></div>
                <SettingsRow label={t.t('about.feedback')} hint={t.t('about.feedbackHint')}>
                    <a className="text-link" href={FEEDBACK_URL} target="_blank" rel="noreferrer">{t.t('about.openFeedback')}</a>
                </SettingsRow>
            </div>
        </section>
    </>
}
