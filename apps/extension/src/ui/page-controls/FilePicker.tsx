import { useId, useRef } from 'react'
import { FileIcon, UploadIcon } from '../icons'
import { captureControlScope, sameControlScope } from './page-control-scope'

export interface FilePickerProps {
    readonly chooseLabel: string
    readonly rechooseLabel: string
    readonly emptyLabel: string
    readonly busyLabel: string
    readonly fileName?: string | undefined
    readonly failed: boolean
    readonly busy: boolean
    readonly disabled: boolean
    readonly scope?: unknown
    readonly canStart: () => boolean
    readonly onFile: (file: File) => void
}

/** Keep the native chooser in the trusted click stack; only an actual file retires the old preview. */
export function FilePicker(props: FilePickerProps) {
    const input = useRef<HTMLInputElement>(null)
    const ticket = useRef<{ scope: unknown; current: () => boolean } | null>(null)
    const latest = useRef(props)
    latest.current = props
    const statusId = useId()
    const { fileName, busy, disabled, failed, chooseLabel, rechooseLabel, emptyLabel, busyLabel } = props
    return <div className="file-picker" aria-busy={busy}>
        <input ref={input} type="file" hidden aria-hidden="true" tabIndex={-1} accept=".json,application/json" disabled={disabled || busy}
            onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                const current = latest.current, opened = ticket.current
                ticket.current = null
                if (!file || !opened || !sameControlScope(opened.scope, current.scope) || !opened.current() || !current.canStart()
                    || current.disabled || current.busy || event.currentTarget.matches(':disabled')) return
                current.onFile(file)
            }} />
        <button type="button" className="file-picker-button" disabled={disabled || busy} aria-describedby={busy || failed ? undefined : statusId}
            onClick={event => {
                const current = latest.current, nativeInput = input.current
                if (current.disabled || current.busy || !current.canStart() || event.currentTarget.matches(':disabled') || !nativeInput?.isConnected || nativeInput.matches(':disabled')) return
                ticket.current = { scope: captureControlScope(current.scope), current: current.canStart }
                nativeInput.click()
            }}><UploadIcon />{busy ? busyLabel : fileName || failed ? rechooseLabel : chooseLabel}</button>
        {!busy && !failed ? <span id={statusId} className="file-picker-name" title={fileName}>
            {fileName ? <FileIcon /> : null}<span>{fileName ?? emptyLabel}</span>
        </span> : null}
    </div>
}
