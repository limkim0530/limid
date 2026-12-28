import type { SelectionSettings, SiteOverride, SitesSettings } from '@limid/contracts'
import { resolveSiteOverrides, resolveSitePolicy } from './site-patterns'

/** The worker supplies a validated, bounded chain ordered from root to leaf. */
export function resolveFrameSiteOverrides(urls: readonly string[], overrides: readonly SiteOverride[], actionIds?: readonly string[]): Omit<SiteOverride, 'pattern'> {
    let resolved: Omit<SiteOverride, 'pattern'> = {}
    for (const url of urls) {
        const { actionId, ...fields } = resolveSiteOverrides(url, overrides)
        resolved = { ...resolved, ...fields, ...(actionId !== undefined && (!actionIds || actionIds.includes(actionId)) ? { actionId } : {}) }
    }
    return resolved
}

/** A child refines defaults but cannot undo an ancestor's exclusion, allow-list failure or pause. */
export function resolveFrameSitePolicy(urls: readonly string[], sites: SitesSettings, defaults: SelectionSettings): { enabled: boolean; inputControls: boolean; autoOpen: boolean } {
    const enabled = urls.length > 0 && urls.every(url => resolveSitePolicy(url, sites, defaults).enabled)
    const override = resolveFrameSiteOverrides(urls, sites.overrides)
    return { enabled, inputControls: override.inputControls ?? defaults.inputControls, autoOpen: enabled && (override.autoOpen ?? defaults.autoOpen) }
}
