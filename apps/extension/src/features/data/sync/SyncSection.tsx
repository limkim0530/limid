import type { SyncBlockResult, SyncBlocks } from '@limid/contracts/sync'
import { isUnencryptedAddress } from '@limid/provider-clients/shared'
import { Fragment, useRef, useState, type SubmitEvent } from 'react'
import { failureText, isPublicErrorCarrier } from '../../../i18n/describe-error'
import { commonMessages } from '../../../i18n/messages/common'
import { optionsMessages } from '../../../i18n/messages/options'
import { useLocale, useMessages } from '../../../i18n/react'
import type { SyncClient } from '../../../platform/chrome/runtime/sync-client'
import { settingsDestinationLabel, settingsIssueLocation } from '../../settings/general-groups'
import { useGeneralExit, useGeneralSection } from '../../settings/general-section-context'
import { useSettingsFocus } from '../../settings/use-settings-focus'
import { SyncKeys, WRONG_PASSPHRASE } from './SyncKeys'
import { useSync } from './use-sync'

const BLOCKS = ['settings', 'vocabulary', 'history'] as const
const DEFAULT_BLOCKS: SyncBlocks = { settings: true, vocabulary: true, history: false }
interface Draft { url: string; username: string; password: string }

/** Sync over WebDAV: connecting, what to sync, and what the last sync did. */
export function SyncSection({ client, dirty }: { client: SyncClient; dirty: boolean }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const locale = useLocale()
    const scope = useGeneralSection()
    const { state, operation, failure, finished, perform } = useSync(client, scope)
    const focus = useSettingsFocus(client, scope)
    const [draft, setDraft] = useState<Draft>()
    /** For the first connection; an existing one keeps its own. */
    const [newBlocks, setNewBlocks] = useState(DEFAULT_BLOCKS)
    /** Shown until the worker has saved them. */
    const [savingBlocks, setSavingBlocks] = useState<SyncBlocks>()
    const [confirm, setConfirm] = useState(false)
    const primary = useRef<HTMLButtonElement>(null)
    const addressField = useRef<HTMLInputElement>(null)
    const disconnectButton = useRef<HTMLButtonElement>(null)
    const retire = (): void => setConfirm(false)
    // A typed password does not stay behind on a page that was left.
    useGeneralExit(() => { retire(); setDraft((previous) => previous && { ...previous, password: '' }) }, retire)

    const connection = state?.connection
    const running = operation === 'connect' || operation === 'run' || state?.running === true
    const busy = operation !== undefined || state?.running === true
    const blocks = savingBlocks ?? connection?.blocks ?? newBlocks
    const nothing = !BLOCKS.some((block) => blocks[block])
    /** Where the choice to sync the API keys is, unless it was made. */
    const keysHint = !blocks.settings || connection?.keys ? undefined : connection && !draft ? 'sync.hintKeysOff' as const : 'sync.hintKeysLater' as const

    /** Controls are disabled while an operation runs; a button may be gone afterwards, the primary one always follows. */
    const start = (trigger: EventTarget | null, kind: Parameters<typeof perform>[0], request: Parameters<typeof perform>[1], settled?: Parameters<typeof perform>[2], target?: () => HTMLElement | null): void => {
        const attempt = focus.capture(trigger instanceof HTMLElement ? trigger : undefined)
        void perform(kind, request, (success) => {
            settled?.(success)
            focus.complete(attempt, target ?? (() => trigger instanceof HTMLInputElement && trigger.type === 'checkbox' ? trigger : primary.current))
        })
    }
    const openForm = (trigger: HTMLElement): void => {
        if (!scope.canStart() || busy) return
        const attempt = focus.capture(trigger)
        retire()
        setDraft({ url: connection?.url ?? '', username: connection?.username ?? '', password: '' })
        focus.complete(attempt, () => addressField.current)
    }
    const closeForm = (trigger: HTMLElement): void => {
        const attempt = focus.capture(trigger)
        setDraft(undefined)
        focus.complete(attempt, () => primary.current)
    }
    const connect = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault()
        if (!draft || dirty || busy || nothing || draft.url.trim() === '') return
        const { url, username, password } = draft
        const known = connection !== undefined && password === ''
        start(document.activeElement, 'connect', (target) => target.connect({ url: url.trim(), username: username.trim(), blocks, ...(known ? {} : { password }) }), (succeeded) => { if (succeeded) setDraft(undefined) })
    }
    const run = (trigger: EventTarget, prefer?: 'local' | 'cloud'): void => {
        if (dirty || busy || nothing) return
        retire()
        start(trigger, 'run', (target) => target.run(prefer))
    }
    const setBlock = (block: keyof SyncBlocks, checkbox: HTMLInputElement): void => {
        if (busy) return
        const next = { ...blocks, [block]: checkbox.checked }
        if (connection) start(checkbox, 'blocks', (target) => { setSavingBlocks(next); return target.setBlocks(next) }, () => setSavingBlocks(undefined))
        else setNewBlocks(next)
    }

    const reasonOf = (reason: unknown): string => isPublicErrorCarrier(reason) ? reason.error.reason ?? '' : ''
    const wordError = (reason: unknown): string => {
        const key = reasonOf(reason) && `sync.error.${reasonOf(reason)}`
        return key !== '' && t.has(key) ? t.t(key) : failureText(reason, common, t.t('sync.failed'))
    }
    const names = (items: readonly string[]): string => items.join(t.t('import.nameSeparator'))
    const parts = (keys: readonly string[]): string => names([...new Set(keys.map((key) => t.t(settingsDestinationLabel(settingsIssueLocation([key])?.destination ?? 'data'))))])
    const done = (block: typeof BLOCKS[number], result: Extract<SyncBlockResult, { status: 'done' }>): string => {
        const { added, updated, removed, uploaded, overflow } = result, name = t.t(`backup.${block}`)
        const full = overflow > 0 ? t.t('sync.result.full', { count: overflow }) : ''
        if (added + updated + removed + uploaded === 0) return t.t('sync.result.none', { name }) + full
        if (block !== 'settings') {
            const changes = ([['sync.result.added', added], ['sync.result.updated', updated], ['sync.result.removed', removed], ['sync.result.sent', uploaded]] as const).flatMap(([key, count]) => count > 0 ? [t.t(key, { count })] : [])
            return t.t('sync.result.entries', { name, changes: changes.join(t.t('sync.result.separator')) }) + full
        }
        return t.t(updated === 0 ? 'sync.result.uploaded' : uploaded === 0 ? 'sync.result.downloaded' : 'sync.result.merged', { name })
    }

    const results = state?.results ?? {}
    const conflict = results.settings?.status === 'conflict' ? results.settings : undefined
    const { missingKeys = [], keys: serverKeys } = results.settings?.status === 'done' ? results.settings : {}
    const visible = BLOCKS.flatMap((block) => { const result = results[block]; return result && (result.status === 'failed' || result.status === 'done' && finished) ? [{ block, result }] : [] })

    const choices = <>
        {BLOCKS.map((block) => <Fragment key={block}>
            <label className="checkbox"><input type="checkbox" checked={blocks[block]} disabled={busy} onChange={(event) => setBlock(block, event.target)} />{t.t(`backup.${block}`)}</label>
            {block === 'settings' && connection?.blocks.settings && !draft ? <SyncKeys on={connection.keys} status={serverKeys} busy={busy} dirty={dirty} start={start} /> : null}
        </Fragment>)}
        <p className="hint">{connection ? t.t('sync.automatic') : ''}{t.t('sync.hint')}{keysHint ? t.t(keysHint) : ''}{blocks.history ? t.t('sync.historyHint') : ''}</p>
    </>
    const unencrypted = (address: string) => isUnencryptedAddress(address) ? <p className="notice" role="note">{t.t('sync.plainHttpWarning')}</p> : null
    const saveFirst = dirty ? <span className="hint">{t.t('backup.saveFirst')}</span> : null
    return (
        <div className="ui-group" data-backup-segment="sync">
            <div className="ui-group-head"><h4 className="ui-group-label">{t.t('sync.title')}</h4>{connection ? <p className="hint" data-last-sync>{state?.syncedAt === undefined ? t.t('sync.never')
                : t.t('sync.last', { time: new Date(state.syncedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p> : null}</div>
            <div className="ui-card ui-card-padded stack">
                {state && draft ? <form className="stack sync-form" onSubmit={connect}>
                    <div className="form-grid">
                        <label className="field">{t.t('sync.address')}<input ref={addressField} type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={2048} required placeholder="https://example.com/dav" value={draft.url} disabled={busy}
                            aria-describedby="sync-address-hint" onChange={(event) => setDraft({ ...draft, url: event.target.value })} /></label>
                        {unencrypted(draft.url)}
                        <label className="field">{t.t('sync.username')}<input type="text" autoComplete="off" spellCheck={false} maxLength={200} value={draft.username} disabled={busy} aria-describedby="sync-login-hint" onChange={(event) => setDraft({ ...draft, username: event.target.value })} /></label>
                        <label className="field">{t.t('sync.password')}<input type="password" autoComplete="new-password" maxLength={1000} placeholder={connection?.username && draft.username.trim() === connection.username ? t.t('sync.passwordKept') : undefined} value={draft.password} disabled={busy} onChange={(event) => setDraft({ ...draft, password: event.target.value })} /></label>
                    </div>
                    <p className="hint"><span id="sync-address-hint">{t.t('sync.addressHint')}</span><span id="sync-login-hint">{t.t('sync.loginHint')}</span></p>
                    {choices}
                    <div className="row">
                        <button ref={primary} type="submit" className="primary" disabled={dirty || busy || nothing || draft.url.trim() === ''}>{t.t(running ? 'sync.running' : 'sync.connect')}</button>
                        <button type="button" disabled={busy} onClick={(event) => closeForm(event.currentTarget)}>{t.t('data.cancel')}</button>
                        {saveFirst}
                    </div>
                </form> : null}
                {state && !draft && !connection ? <>
                    <p className="hint">{t.t('sync.intro')}</p>
                    <div className="row"><button ref={primary} type="button" className="primary" disabled={busy} onClick={(event) => openForm(event.currentTarget)}>{t.t('sync.setup')}</button></div>
                </> : null}
                {connection && !draft ? <>
                    <p className="sync-connection">{connection.url}{connection.username === '' ? '' : ` · ${connection.username}`}</p>
                    {unencrypted(connection.url)}
                    {choices}
                    <div className="row" onKeyDown={(event) => { if (event.key === 'Escape' && confirm && !busy) { event.preventDefault(); event.stopPropagation(); retire() } }}>
                        <button ref={primary} type="button" className="primary" disabled={dirty || busy || nothing} onClick={(event) => run(event.currentTarget)}>{t.t(running ? 'sync.running' : 'sync.now')}</button>
                        {confirm ? <>
                            <button ref={disconnectButton} type="button" className="quiet danger" disabled={busy} onClick={(event) => { retire(); start(event.currentTarget, 'disconnect', (target) => target.disconnect()) }}>{t.t('sync.disconnectNow')}</button>
                            <button type="button" disabled={busy} onClick={retire}>{common.t('action.keep')}</button>
                            <span className="hint">{t.t('sync.disconnectHint')}</span>
                        </> : <>
                            <button type="button" disabled={busy} onClick={(event) => openForm(event.currentTarget)}>{t.t('sync.change')}</button>
                            <button type="button" className="quiet danger" disabled={busy} onClick={(event) => {
                                if (!scope.canStart()) return
                                const attempt = focus.capture(event.currentTarget)
                                setConfirm(true)
                                focus.complete(attempt, () => disconnectButton.current)
                            }}>{t.t('sync.disconnect')}</button>
                            {saveFirst}
                        </>}
                    </div>
                </> : null}
                {failure !== undefined && reasonOf(failure) !== WRONG_PASSPHRASE ? <p className="alert" role="alert">{wordError(failure)}</p> : null}
                {connection && !busy && !draft ? <>
                    {state?.error && failure === undefined ? <p className="alert" role="alert">{wordError({ error: state.error })}</p> : null}
                    {conflict ? <div className="notice stack" role="alert" data-sync-conflict>
                        <p>{t.t(conflict.first ? 'sync.conflictFirst' : 'sync.conflict', { parts: parts(conflict.parts) })}</p>
                        <div className="row">
                            <button type="button" disabled={dirty} onClick={(event) => run(event.currentTarget, 'local')}>{t.t('sync.useLocal')}</button>
                            <button type="button" disabled={dirty} onClick={(event) => run(event.currentTarget, 'cloud')}>{t.t('sync.useCloud')}</button>
                        </div>
                    </div> : null}
                    {visible.length > 0 ? <div role="status"><ul className="stack" data-backup-results>
                        {visible.map(({ block, result }) => <li key={block} className={result.status === 'failed' ? 'alert' : undefined}>{result.status === 'failed'
                            ? t.t('sync.result.failed', { name: t.t(`backup.${block}`), problem: wordError(result) }) : result.status === 'done' ? done(block, result) : null}</li>)}
                    </ul></div> : null}
                    {missingKeys.length > 0 ? <p className="notice" role="status">{t.t('sync.missingKeys', { providers: names(missingKeys) })}{serverKeys === 'available' ? t.t('sync.missingKeysOnServer') : ''}</p> : null}
                </> : null}
            </div>
        </div>
    )
}
