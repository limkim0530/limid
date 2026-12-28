import type { Locale } from '@limid/contracts'
import { useLayoutEffect } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { regionCaptureMessages } from '../../i18n/messages/region-capture'
import { LocaleProvider, useDocumentLocale, useMessages } from '../../i18n/react'
import { applyAppearance } from '../appearance/apply-appearance'
import { applyTheme } from '../appearance/apply-theme'
import { observeInputModality } from '../../ui/input-modality'
import type { RegionCaptureClient } from './client'
import type { OpenedCapture } from './open-capture'
import { RegionCaptureApp, type RegionCaptureAppProps } from './RegionCaptureApp'

export interface RegionCaptureRootProps extends Pick<RegionCaptureAppProps, 'runtime' | 'translation' | 'connect' | 'writeText'> {
    opened: OpenedCapture
    /** Interface language when the claim failed and the worker sent no look. */
    fallbackLocale: Locale
    client: RegionCaptureClient
}

/** Applies the global look, then shows the overlay or the "capture expired" notice. */
export function RegionCaptureRoot({ opened, fallbackLocale, client, ...props }: RegionCaptureRootProps) {
    const locale = opened.look?.locale ?? fallbackLocale
    const t = useMessages(regionCaptureMessages, locale)
    const common = useMessages(commonMessages, locale)
    useDocumentLocale(locale, t.t('doc.title'))
    useLayoutEffect(() => {
        if (!opened.look) return
        applyTheme(document.documentElement, opened.look.theme)
        applyAppearance(document.documentElement, opened.look.appearance)
    }, [opened])
    useLayoutEffect(() => observeInputModality(document.documentElement), [])
    return <LocaleProvider locale={locale}>
        {opened.ok ? <RegionCaptureApp mode={opened.mode} image={opened.image} preset={opened.preset} ocr={opened.ocr} client={client} {...props} />
            : <main className="region-overlay region-overlay--expired">
                <section className="ai-card region-card region-card--expired" role="alertdialog" aria-label={t.t('status.expired')}>
                    <p>{t.t('status.expired')}</p>
                    {/* The only control: Enter or Space closes, as does Esc. */}
                    <button type="button" className="ai-btn ai-btn--primary" autoFocus onClick={() => client.close()}>{common.t('action.close')}</button>
                </section>
            </main>}
    </LocaleProvider>
}
