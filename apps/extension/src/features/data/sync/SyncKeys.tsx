import { MIN_PASSPHRASE_LENGTH } from '@limid/contracts/backup-limits'
import type { SyncState } from '@limid/contracts/sync'
import { useLayoutEffect, useRef, useState, type SubmitEvent } from 'react'
import { isPublicErrorCarrier } from '../../../i18n/describe-error'
import { optionsMessages } from '../../../i18n/messages/options'
import { useMessages } from '../../../i18n/react'
import type { SyncClient } from '../../../platform/chrome/runtime/sync-client'
import { useGeneralExit } from '../../settings/general-section-context'

export const WRONG_PASSPHRASE = 'sync-passphrase'

export interface SyncKeysProps {
    /** Whether this device syncs its keys. */
    on: boolean
    /** Keys on the server that this device does not use, or can no longer open. */
    status: 'available' | 'locked' | undefined
    busy: boolean
    dirty: boolean
    start: (trigger: EventTarget | null, kind: 'run' | 'blocks', request: (client: SyncClient) => Promise<SyncState>, settled: (succeeded: boolean) => void, target: () => HTMLElement | null) => void
}

/** API keys are synced only after a passphrase was entered on this device. */
export function SyncKeys({ on: saved, status, busy, dirty, start }: SyncKeysProps) {
    const t = useMessages(optionsMessages)
    /** Selected, but not on before the passphrase is entered. */
    const [selected, setSelected] = useState(false)
    /** Shown until the worker has saved it. */
    const [turningOff, setTurningOff] = useState(false)
    const [replacing, setReplacing] = useState(false)
    const [passphrase, setPassphrase] = useState('')
    const [repeated, setRepeated] = useState('')
    /** The last passphrase did not open the keys on the server; so there are some, whatever the last sync knew. */
    const [refused, setRefused] = useState<'now' | 'before'>()
    const checkbox = useRef<HTMLInputElement>(null)
    const field = useRef<HTMLInputElement>(null)
    const switched = useRef(false)
    const enter = (first: string, second: string): void => { setPassphrase(first); setRepeated(second); setRefused((previous) => previous && 'before') }
    useGeneralExit(() => enter('', ''))
    const close = (): void => { setSelected(false); setReplacing(false); setPassphrase(''); setRepeated(''); setRefused(undefined) }

    const switchTo = (replace: boolean): void => { switched.current = true; enter('', ''); setReplacing(replace) }
    useLayoutEffect(() => {
        if (switched.current) field.current?.focus()
        switched.current = false
    }, [replacing])

    const on = saved && !turningOff
    const locked = on && status === 'locked'
    const twice = replacing || status === undefined && refused === undefined
    const problem = passphrase.length < MIN_PASSPHRASE_LENGTH ? twice || passphrase !== '' ? t.t('backup.passphraseShort', { min: MIN_PASSPHRASE_LENGTH }) : ''
        : twice && passphrase !== repeated ? t.t('backup.passphraseMismatch') : ''
    const ready = !dirty && !busy && passphrase !== '' && problem === ''
    const toggle = (input: HTMLInputElement): void => {
        if (busy) return
        close()
        if (input.checked) setSelected(true)
        else if (on) start(input, 'blocks', (client) => { setTurningOff(true); return client.setKeys({ on: false }) }, () => setTurningOff(false), () => checkbox.current)
    }
    const submit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault()
        if (!ready) return
        let opened = false
        start(document.activeElement, 'run', (client) => client.setKeys({ on: true, passphrase, replace: replacing }).catch((reason: unknown) => {
            if (isPublicErrorCarrier(reason) && reason.error.reason === WRONG_PASSPHRASE) setRefused('now')
            throw reason
        }), (succeeded) => { opened = succeeded; if (succeeded) close() }, () => opened ? checkbox.current : field.current)
    }

    return <>
        <label className="checkbox"><input ref={checkbox} type="checkbox" checked={on || selected} disabled={busy} onChange={(event) => toggle(event.target)} />{t.t('import.blockKeys')}</label>
        {locked || !on && selected ? <form className="stack backup-passphrase" onSubmit={submit}>
            <p className={locked && !replacing ? 'notice' : 'hint'} id="sync-keys-hint">{t.t(replacing ? 'sync.keysReplace' : locked ? 'sync.keysLocked' : twice ? 'sync.keysNew' : 'sync.keysUnlock')}</p>
            <div className="form-grid">
                <label className="field">{t.t('backup.passphrase')}<input ref={field} type="password" autoComplete={twice ? 'new-password' : 'off'} maxLength={1000} value={passphrase} disabled={busy}
                    aria-describedby="sync-keys-hint sync-keys-problem" onChange={(event) => enter(event.target.value, repeated)} /></label>
                {twice ? <label className="field">{t.t('backup.passphraseAgain')}<input type="password" autoComplete="new-password" maxLength={1000} value={repeated} disabled={busy}
                    aria-describedby="sync-keys-problem" onChange={(event) => enter(passphrase, event.target.value)} /></label> : null}
            </div>
            <p className="hint" id="sync-keys-problem" role="status">{busy ? '' : problem}</p>
            {refused === 'now' && !busy ? <p className="alert" role="alert">{t.t(`sync.error.${WRONG_PASSPHRASE}`)}</p> : null}
            <div className="row">
                <button type="submit" disabled={!ready}>{t.t(replacing ? 'sync.keysNewPassphrase' : twice ? 'sync.keysTurnOn' : 'import.unlock')}</button>
                {replacing ? <button type="button" disabled={busy} onClick={() => switchTo(false)}>{t.t('data.cancel')}</button>
                    : twice ? null : <button type="button" className="quiet" disabled={busy} onClick={() => switchTo(true)}>{t.t('sync.keysNewPassphrase')}</button>}
            </div>
        </form> : null}
    </>
}
