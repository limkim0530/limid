import { createContext, useContext, useId, type ReactNode } from 'react'

/** Problems the last Save found, by field name (`SettingsIssue.field`), already worded. */
const FieldIssues = createContext<ReadonlyMap<string, string>>(new Map())
export const FieldIssuesProvider = FieldIssues.Provider

export interface FieldIssue {
    /** Spread on the control: names it for Options, which moves focus here, and marks it while it is wrong. */
    readonly mark: { 'data-settings-field'?: string; 'aria-invalid'?: true }
    /** Undefined while the field is fine; belongs on `aria-describedby` together with `note`. */
    readonly noteId: string | undefined
    readonly note: ReactNode
}

export function useFieldIssue(field: string | undefined): FieldIssue {
    const message = useContext(FieldIssues).get(field ?? '')
    const id = useId()
    return {
        mark: { ...(field === undefined ? {} : { 'data-settings-field': field }), ...(message === undefined ? {} : { 'aria-invalid': true as const }) },
        noteId: message === undefined ? undefined : id,
        note: message === undefined ? null : <p id={id} className="field-error">{message}</p>,
    }
}

export function findSettingsField(root: HTMLElement | null, field: string): HTMLElement | undefined {
    return [...root?.querySelectorAll<HTMLElement>('[data-settings-field]') ?? []].find(node => node.dataset.settingsField === field)
}
