/** Closed Options-only navigation; none of these keys enter Settings or backups. */
export const GENERAL_GROUPS = ['translation', 'appearance', 'selection', 'ocr', 'speech', 'learning', 'sites', 'data', 'shortcuts', 'privacy', 'reset', 'about'] as const
export type GeneralGroup = typeof GENERAL_GROUPS[number]
export const CONFIGURATION_DESTINATIONS = ['providers', 'actions'] as const
export type SettingsDestination = typeof CONFIGURATION_DESTINATIONS[number] | GeneralGroup
export interface SettingsLocation { destination: SettingsDestination; index?: number }
export type GeneralOperationKey = 'history-clear' | 'vocabulary-clear' | 'data-transfer' | 'data-sync' | 'settings-reset'
export type GeneralOperationPhase = 'running' | 'succeeded' | 'failed'
export const GENERAL_OPERATION_GROUPS: Record<GeneralOperationKey, GeneralGroup> = {
    'history-clear': 'learning', 'vocabulary-clear': 'learning', 'data-transfer': 'data', 'data-sync': 'data', 'settings-reset': 'reset',
}

export function isGeneralGroup(value: string): value is GeneralGroup {
    return (GENERAL_GROUPS as readonly string[]).includes(value)
}

export function isSettingsDestination(value: string): value is SettingsDestination {
    return value === 'providers' || value === 'actions' || isGeneralGroup(value)
}

export function settingsDestinationLabel(destination: SettingsDestination): `general.group.${GeneralGroup}` | 'nav.providers' | 'nav.actions' {
    return isGeneralGroup(destination) ? `general.group.${destination}` : `nav.${destination}`
}

/** Where a Schema issue is fixed; root issues have no page of their own. */
export function settingsIssueLocation(path: readonly PropertyKey[]): SettingsLocation | undefined {
    switch (path[0]) {
        case 'translation': case 'rendering': return { destination: 'translation' }
        case 'appearance': return { destination: 'appearance' }
        case 'selection': case 'quickCard': return { destination: 'selection' }
        case 'ocr': return { destination: 'ocr' }
        case 'sites': return { destination: 'sites' }
        case 'history': case 'vocabulary': return { destination: 'learning' }
        case 'speech': return { destination: 'speech' }
        case 'defaultProviderId': return { destination: 'providers' }
        case 'providers': case 'actions': {
            const index = path[1]
            return typeof index === 'number' ? { destination: path[0], index } : { destination: path[0] }
        }
        default: return undefined
    }
}
