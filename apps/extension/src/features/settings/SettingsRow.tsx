import type { ReactNode } from 'react'

export interface SettingsRowProps {
    readonly label: ReactNode
    readonly hint?: ReactNode
    readonly htmlFor?: string
    readonly hintId?: string
    readonly wide?: boolean
    readonly children: ReactNode
}

export function SettingsRow({ label, hint, htmlFor, hintId, wide, children }: SettingsRowProps) {
    return <div className="setting-row">
        <div className="setting-label">
            {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
            {hint ? <div className="hint" id={hintId}>{hint}</div> : null}
        </div>
        <div className={wide ? 'setting-control wide' : 'setting-control'}>{children}</div>
    </div>
}
