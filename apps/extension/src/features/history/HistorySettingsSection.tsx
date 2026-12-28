import { HISTORY_MAX_ITEMS, HISTORY_MIN_ITEMS, type HistorySettings, type HistoryStats } from '@limid/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { failureText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import { useGeneralExit, useGeneralSection } from '../settings/general-section-context'
import { useFieldIssue } from '../settings/field-issue'
import { SettingsRow } from '../settings/SettingsRow'
import { CheckboxSwitch } from '../../ui/CheckboxSwitch'
import { TrashIcon } from '../../ui/icons'

export function HistorySettingsSection({ value, onChange, client }: { value: HistorySettings; onChange: (value: HistorySettings) => void; client: HistoryClient }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const scope = useGeneralSection()
    const [stats, setStats] = useState<HistoryStats>()
    const [reading, setReading] = useState(true)
    const [writing, setWriting] = useState(false)
    const [confirm, setConfirm] = useState(false)
    const confirmRef = useRef(false)
    const confirmation = (next: boolean): void => { confirmRef.current = next; setConfirm(next) }
    const retireConfirmation = (): void => { confirmation(false) }
    useGeneralExit(retireConfirmation, retireConfirmation)
    const [notice, setNotice] = useState<{ cleared: true } | { failure: unknown } | undefined>()
    const generation = useRef(0)
    const lifecycle = useRef(0)
    const active = useRef(true)
    const writeBusy = useRef(false)
    const refresh = useCallback(async () => {
        const token = ++generation.current
        if (writeBusy.current) return
        setReading(true)
        try {
            const next = await client.stats()
            if (active.current && token === generation.current) setStats(next)
        } catch {
            if (active.current && token === generation.current) setStats(undefined)
        } finally {
            if (active.current && token === generation.current) setReading(false)
        }
    }, [client])

    useEffect(() => {
        active.current = true
        const owner = ++lifecycle.current
        writeBusy.current = false
        setWriting(false)
        void refresh()
        const stop = client.subscribe(() => { void refresh() })
        const focus = () => { void refresh() }
        const visible = () => { if (document.visibilityState === 'visible') void refresh() }
        window.addEventListener('focus', focus)
        document.addEventListener('visibilitychange', visible)
        return () => {
            stop()
            window.removeEventListener('focus', focus)
            document.removeEventListener('visibilitychange', visible)
            if (lifecycle.current === owner) {
                active.current = false
                lifecycle.current += 1
                generation.current += 1
            }
        }
    }, [client, refresh])

    const clear = async (): Promise<void> => {
        if (!scope.canStart() || !confirmRef.current || writeBusy.current || reading || !stats?.count) return
        const owner = lifecycle.current
        writeBusy.current = true
        generation.current += 1
        setWriting(true)
        setNotice(undefined)
        const report = scope.beginOperation('history-clear')
        try {
            await client.clear()
            if (!active.current || owner !== lifecycle.current) return
            confirmation(false)
            setNotice({ cleared: true })
            report?.complete('succeeded')
        } catch (reason) {
            if (active.current && owner === lifecycle.current) { setNotice({ failure: reason ?? new Error('clear failed') }); report?.complete('failed') }
        } finally {
            if (active.current && owner === lifecycle.current) {
                writeBusy.current = false
                setWriting(false)
                await refresh()
            }
        }
    }

    const limitIssue = useFieldIssue('history.maxItems')
    const cancelConfirmation = (): void => { if (scope.canStart() && !writeBusy.current) confirmation(false) }

    return (
        <section className="ui-group" aria-label={t.t('history.label')} aria-busy={reading || writing}>
            <h3 className="ui-group-label">{t.t('history.title')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('history.enabled')} hint={t.t('history.enabledHint')} htmlFor="settings-history-enabled">
                    <CheckboxSwitch id="settings-history-enabled" label={t.t('history.enabled')} checked={value.enabled} onChange={enabled => onChange({ ...value, enabled })} />
                </SettingsRow>
                <SettingsRow label={t.t('history.keepAtMost')} hint={t.t('history.rangeHint')} htmlFor="settings-history-limit" wide>
                    <input id="settings-history-limit" type="number" {...limitIssue.mark} aria-describedby={limitIssue.noteId} aria-label={t.t('history.maxItems')} min={HISTORY_MIN_ITEMS} max={HISTORY_MAX_ITEMS} step={100} value={value.maxItems} onChange={(event) => onChange({ ...value, maxItems: Number(event.target.value) })} />{limitIssue.note}
                </SettingsRow>
                <div className="card-footer stack">
                    <div className="records-summary">
                        <span className="hint">{stats === undefined ? reading ? common.t('action.loading') : t.t('history.countUnavailable') : t.t('history.stored', { count: stats.count, favoriteCount: stats.favoriteCount })}</span>
                        {!reading && stats === undefined ? <button type="button" onClick={() => { if (scope.canStart()) void refresh() }}>{common.t('action.retry')}</button> : null}
                        {!confirm ? <button type="button" className="quiet danger" disabled={reading || writing || !stats?.count} onClick={() => { if (scope.canStart()) confirmation(true) }}><TrashIcon />{t.t('history.clear')}</button> : null}
                    </div>
                    <p className="hint">{t.t('history.hint')}</p>
                    {confirm ? <div className="notice stack history-settings-confirm" role="group" aria-label={t.t('history.confirmClear')} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelConfirmation() } }}>
                        <p>{t.t('history.confirmClear')}</p>
                        <div className="row">
                            <button type="button" className="quiet danger" disabled={reading || writing} onClick={() => void clear()}><TrashIcon />{t.t('history.deleteAll')}</button>
                            <button type="button" disabled={writing} onClick={cancelConfirmation}>{common.t('action.keep')}</button>
                        </div>
                    </div> : null}
                    {notice ? <p className={'cleared' in notice ? 'hint' : 'alert'} role={'cleared' in notice ? 'status' : 'alert'}>{'cleared' in notice ? t.t('history.cleared') : failureText(notice.failure, common, t.t('history.clearFailed'))}</p> : null}
                </div>
            </div>
        </section>
    )
}
