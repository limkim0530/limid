import type { Locale } from '@limid/contracts'
import { useEffect, useRef, useState } from 'react'
import { consentMessages } from '../../i18n/messages/consent'
import { useDocumentLocale, useMessages } from '../../i18n/react'
import { PRIVACY_POLICY_URL } from '../../platform/project-links'
import { observeInputModality } from '../../ui/input-modality'

/** Says where text, pictures and keys go and asks for the user's agreement. */
export function ConsentPage({ locale, onAccept }: { locale: Locale; onAccept: () => Promise<void> }) {
    const t = useMessages(consentMessages, locale)
    const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
    const page = useRef<HTMLElement>(null)
    const title = useRef<HTMLHeadingElement>(null)
    useDocumentLocale(locale, 'Limid')
    useEffect(() => page.current ? observeInputModality(page.current) : undefined, [])
    // After a withdrawal the button that was pressed is gone.
    useEffect(() => { title.current?.focus() }, [])
    const accept = async (): Promise<void> => {
        setState('saving')
        try { await onAccept() } catch { setState('failed') }
    }
    return <main ref={page} className="consent-page ui-controls">
        <div className="consent-content">
            <header>
                <p className="consent-name"><img className="consent-icon" src="/icon/48.png" alt="" width={16} height={16} />Limid</p>
                <h1 ref={title} tabIndex={-1}>{t.t('consent.title')}</h1>
                <p>{t.t('consent.intro')}</p>
            </header>
            <div className="ui-card">
                <section><h2>{t.t('consent.providerTitle')}</h2><p>{t.t('consent.provider')}</p><p>{t.t('consent.automatic')}</p></section>
                <section><h2>{t.t('consent.localTitle')}</h2><p>{t.t('consent.local')}</p></section>
                <section><h2>{t.t('consent.speechTitle')}</h2><p>{t.t('consent.speech')}</p></section>
                <section><h2>{t.t('consent.developerTitle')}</h2><p>{t.t('consent.developer')}</p></section>
            </div>
            <div className="ui-card"><section><h2>{t.t('consent.nextTitle')}</h2><ol><li>{t.t('consent.nextProvider')}</li><li>{t.t('consent.nextReload')}</li></ol></section></div>
            <div className="consent-actions">
                <button type="button" className="primary" disabled={state === 'saving'} onClick={() => void accept()}>{t.t('consent.accept')}</button>
                <p className="hint">{t.t('consent.withdraw')} <a className="text-link" href={PRIVACY_POLICY_URL[t.locale]} target="_blank" rel="noreferrer">{t.t('consent.policy')}</a></p>
            </div>
            {state === 'failed' ? <p className="alert" role="alert">{t.t('consent.failed')}</p> : null}
        </div>
    </main>
}
