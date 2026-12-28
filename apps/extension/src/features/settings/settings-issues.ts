import type { Settings } from '@limid/contracts'
import type { OptionsMessages } from '../../i18n/messages/options'
import type { Translator } from '../../i18n/translator'
import { settingsIssueLocation, type SettingsLocation } from './general-groups'

/** What is read from a zod issue; the settings schema adds `params.reason` to its own rules. */
export interface SchemaIssue {
    readonly code?: string | undefined
    readonly message: string
    readonly path: readonly PropertyKey[]
    readonly origin?: unknown
    readonly minimum?: unknown
    readonly maximum?: unknown
    readonly params?: { readonly reason?: unknown } | undefined
}

/** One thing that keeps the draft from being saved, tied to the field that shows it. */
export interface SettingsIssue {
    /** Names the field across edits, so an item is named by its ID and not by its position. */
    readonly field: string
    readonly location: SettingsLocation | undefined
    /** Position of the model the field belongs to. */
    readonly model?: number
    /** Selects the `issue.*` copy; without one the schema's own sentence is shown. */
    readonly reason?: string
    readonly limit?: number
    readonly message: string
}

const EMPTY_FIELDS: Readonly<Record<string, string>> = {
    'providers.name': 'provider-name-empty', 'providers.baseUrl': 'base-url-empty', 'providers.models.id': 'model-id-empty', 'actions.name': 'action-name-empty',
}

function wording(issue: SchemaIssue): { reason?: string; limit?: number } {
    if (typeof issue.params?.reason === 'string') return { reason: issue.params.reason }
    if (issue.origin === 'string' && issue.code === 'too_small') {
        const reason = EMPTY_FIELDS[issue.path.filter(part => typeof part === 'string').join('.')]
        return reason ? { reason } : {}
    }
    if (issue.origin !== 'number') return {}
    if (issue.code === 'too_small' && typeof issue.minimum === 'number') return { reason: 'number-min', limit: issue.minimum }
    if (issue.code === 'too_big' && typeof issue.maximum === 'number') return { reason: 'number-max', limit: issue.maximum }
    return {}
}

export function collectSettingsIssues(found: readonly SchemaIssue[], settings: Settings): SettingsIssue[] {
    const issues: SettingsIssue[] = []
    const add = (issue: SettingsIssue): void => { if (!issues.some(item => item.field === issue.field && item.reason === issue.reason)) issues.push(issue) }
    /** Providers with a model ID to fix: their default model follows it and needs no line of its own. */
    const models = new Set(found.filter(({ path }) => path[0] === 'providers' && path[2] === 'models').map(({ path }) => path[1]))
    for (const issue of found) {
        const [list, index, ...rest] = issue.path
        const base = { location: settingsIssueLocation(issue.path), message: issue.message, ...wording(issue) }
        const item = (list === 'providers' || list === 'actions') && typeof index === 'number' ? settings[list][index] : undefined
        if (!item) { add({ ...base, field: issue.path.join('.') }); continue }
        const owner = `${String(list)}.${item.id}`
        if (rest[0] === 'defaultModelId' && models.has(index)) continue
        if (rest[0] !== 'models' || !('models' in item)) { add({ ...base, field: [owner, ...rest].join('.') }); continue }
        let model = rest[1]
        if (base.reason === 'model-ids-duplicate') {
            const ids = item.models.map(entry => entry.id.trim())
            model = ids.findIndex((id, position) => id !== '' && ids.indexOf(id) < position)
            // Several blank IDs are reported one by one as blank.
            if (model === -1) continue
            add({ ...base, model, field: `${owner}.models.${model}.id` })
        } else if (typeof model !== 'number') add({ ...base, field: [owner, ...rest].join('.') })
        // A capability profile explains itself where it is edited.
        else add({ ...base, model, field: rest[2] === 'capabilities' ? `${owner}.models.${model}.capabilities` : [owner, ...rest].join('.') })
    }
    return issues
}

/** After an edit: what the last Save found and is still wrong. Nothing new is raised while the user is typing. */
export function remainingSettingsIssues(previous: readonly SettingsIssue[], now: readonly SettingsIssue[]): SettingsIssue[] {
    return now.filter(issue => previous.some(item => item.field === issue.field))
}

export function settingsIssueText(issue: SettingsIssue, t: Translator<OptionsMessages>): string {
    const key = `issue.${issue.reason ?? ''}`
    return t.has(key) ? t.t(key, issue.limit === undefined ? undefined : { limit: issue.limit }) : issue.message
}
