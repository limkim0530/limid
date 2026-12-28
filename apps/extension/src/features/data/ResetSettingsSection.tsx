import type { Settings } from '@limid/contracts'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { failureText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { SettingsClient } from '../../platform/chrome/runtime/settings-client'
import { useSettingsReadOwner, type SettingsMutationLease } from '../settings/settings-read-owner'
import { useSettingsFocus } from '../settings/use-settings-focus'
import { useGeneralExit, useGeneralSection } from '../settings/general-section-context'
import { SettingsRow } from '../settings/SettingsRow'
import { RefreshIcon } from '../../ui/icons'

export interface ResetSettingsProps {
    settings: Pick<SettingsClient, 'reset'>
    /** Receives the defaults the worker answered with; the page adopts them as the new draft. */
    onReset: (next: Settings) => void
    disabled?: boolean | undefined
    isDisabled?: (() => boolean) | undefined
    beginReset?: (() => SettingsMutationLease | undefined) | undefined
    /** Places the buttons; the outcome follows below. */
    place?: ((buttons: ReactNode) => ReactNode) | undefined
}

/**
 * Two-step "Reset all settings" control. Used on the Reset page and in the
 * load-failure placeholder when the stored settings are unreadable; the
 * placeholder, and the control with it, goes away once `onReset` receives the
 * defaults.
 */
export function ResetSettingsControl({ settings, onReset, disabled = false, isDisabled, beginReset, place = buttons => buttons }: ResetSettingsProps) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const scope = useGeneralSection()
    const [confirm, setConfirm] = useState(false)
    const confirmRef = useRef(false)
    const { owner, mutation } = useSettingsReadOwner(settings)
    const busy = mutation !== undefined
    const disabledRef = useRef(disabled)
    disabledRef.current = disabled
    const isDisabledRef = useRef(isDisabled)
    isDisabledRef.current = isDisabled
    const blocked = (): boolean => disabledRef.current || isDisabledRef.current?.() === true
    const outerLease = useRef<SettingsMutationLease | undefined>(undefined)
    const resetButton = useRef<HTMLButtonElement | null>(null)
    const confirmButton = useRef<HTMLButtonElement | null>(null)
    const focus = useSettingsFocus(settings, scope)
    const [failure, setFailure] = useState<unknown>()
    const [done, setDone] = useState(false)
    const retireConfirmation = (): void => { confirmRef.current = false; setConfirm(false) }
    useGeneralExit(() => { retireConfirmation(); setDone(false) }, retireConfirmation)
    useLayoutEffect(() => {
        confirmRef.current = false
        setConfirm(false)
        setFailure(undefined)
        setDone(false)
        return () => { outerLease.current?.release(); outerLease.current = undefined }
    }, [owner])

    const reset = async (): Promise<void> => {
        if (!scope.canStart() || !confirmRef.current || blocked() || owner.busy()) return
        const local = owner.beginMutation('reset')
        if (!local) return
        const lease = beginReset?.()
        if (beginReset && !lease) { local.release(); return }
        outerLease.current = lease
        const current = (): boolean => local.current() && (!lease || lease.current())
        const attempt = focus.capture(confirmButton.current ?? undefined)
        setFailure(undefined)
        const report = scope.beginOperation('settings-reset')
        try {
            const next = await settings.reset()
            if (!current()) return
            confirmRef.current = false
            setConfirm(false)
            onReset(next)
            setDone(true)
            report?.complete('succeeded')
            focus.complete(attempt, () => resetButton.current)
        } catch (reason) {
            if (current()) {
                setFailure(reason ?? new Error('reset failed'))
                report?.complete('failed')
                focus.complete(attempt, () => confirmButton.current)
            }
        } finally {
            local.release()
            lease?.release()
            if (outerLease.current === lease) outerLease.current = undefined
        }
    }

    return (
        <>
            {place(<div className="row" onKeyDown={event => {
                if (event.key === 'Escape' && scope.canStart() && !owner.busy() && !blocked()) { event.preventDefault(); event.stopPropagation(); retireConfirmation() }
            }}>
                {confirm ? (
                    <>
                        <button ref={confirmButton} type="button" className="quiet danger" disabled={busy || disabled} onClick={() => void reset()}><RefreshIcon />{t.t('data.resetNow')}</button>
                        <button type="button" disabled={busy || disabled} onClick={() => {
                            if (!scope.canStart() || owner.busy() || blocked() || !owner.current()) return
                            confirmRef.current = false
                            setConfirm(false)
                            setFailure(undefined)
                        }}>{common.t('action.keep')}</button>
                    </>
                ) : (
                    <button ref={resetButton} type="button" className="quiet danger" disabled={disabled} onClick={() => {
                        if (!scope.canStart() || owner.busy() || blocked() || !owner.current()) return
                        confirmRef.current = true
                        setConfirm(true)
                        setDone(false)
                    }}><RefreshIcon />{t.t('data.reset')}</button>
                )}
            </div>)}
            {failure !== undefined ? <p className="alert reset-feedback" role="alert">{failureText(failure, common, t.t('data.resetFailed'))}</p> : null}
            {done ? <p className="notice reset-feedback" role="status">{t.t('data.resetDone')}</p> : null}
        </>
    )
}

/** The Reset page. */
export function ResetSettingsSection({ onOpenBackup, ...reset }: Omit<ResetSettingsProps, 'place'> & { onOpenBackup: () => void }) {
    const t = useMessages(optionsMessages)
    return <section className="ui-group reset-section" aria-labelledby="reset-heading">
        <h3 id="reset-heading" className="sr-only">{t.t('general.group.reset')}</h3>
        <div className="ui-card">
            <SettingsRow label={t.t('data.backupFirst')} hint={t.t('data.backupFirstHint')}><button type="button" onClick={onOpenBackup}>{t.t('data.openBackup')}</button></SettingsRow>
            <ResetSettingsControl {...reset} place={buttons => <SettingsRow label={t.t('data.reset')} hint={t.t('data.resetHint')}>{buttons}</SettingsRow>} />
        </div>
    </section>
}
