import { appearancePreferencesSchema, projectSettings, runtimeRequestV1Schema, type QuickCardPosition, type RuntimeResponseV1, type SettingsProjectionV1, type Settings } from '@limid/contracts'
import { resolveFrameSiteOverrides, resolveFrameSitePolicy } from '@limid/core/sites'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'
import { resolveLocale } from '../i18n/locale'
import type { QuickCardPositionRepository } from '../platform/chrome/storage/chrome-quick-card-position-repository'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { silentDiagnostics, type DiagnosticLogger } from './diagnostics'
import { isWebPageContentScript, type MessageSenderInfo } from './management-handler'

/** Order-sensitive comparison of two rule lists; an unknown previous list counts as changed so open pages re-check. */
export function siteRulesChanged(previous: readonly string[] | undefined, next: readonly string[]): boolean {
    if (!previous) return true
    return previous.length !== next.length || previous.some((rule, index) => rule !== next[index])
}

/** What the page policy reply is built from. */
type PagePolicySource = Pick<Settings, 'sites' | 'appearance' | 'selection' | 'quickCard' | 'vocabulary' | 'translation'>

type SitePolicyPayload = Extract<RuntimeResponseV1, { type: 'site-policy' }>['payload']

/** Chrome retains the injection URL in sender.url after SPA pushState; only accept a bounded pathname on that origin. */
export function pageUrlForPath(senderUrl: string | undefined, path: unknown): string | undefined {
    if (!senderUrl || typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 || path.includes('?') || path.includes('#') || path.includes('\\') || /\p{Cc}/u.test(path)) return senderUrl
    try {
        const base = new URL(senderUrl)
        if (base.protocol !== 'http:' && base.protocol !== 'https:') return senderUrl
        return base.origin + path
    } catch { return senderUrl }
}

/**
 * Anything the page policy reply is built from changed: site rules, the theme, the
 * interface language, the text-control switch, translate on selection or the card
 * preferences, and marking saved words together with the language pair it depends
 * on. The remembered card position has its own storage key and change listener.
 */
export function pagePolicyChanged(previous: PagePolicySource | undefined, next: PagePolicySource): boolean {
    return JSON.stringify(previous?.sites) !== JSON.stringify(next.sites)
        || previous?.appearance.theme !== next.appearance.theme
        || previous?.appearance.language !== next.appearance.language
        || previous?.appearance.fontSize !== next.appearance.fontSize
        || previous?.appearance.density !== next.appearance.density
        || previous?.appearance.accentColor !== next.appearance.accentColor
        || previous?.appearance.cardOpacity !== next.appearance.cardOpacity
        || previous?.selection.inputControls !== next.selection.inputControls
        || previous?.selection.autoOpen !== next.selection.autoOpen
        || JSON.stringify(previous?.quickCard) !== JSON.stringify(next.quickCard)
        || previous?.vocabulary.highlight !== next.vocabulary.highlight
        || next.vocabulary.highlight && JSON.stringify(previous.translation.autoTargets) !== JSON.stringify(next.translation.autoTargets)
}

/** Only effective defaults for this page leave the worker, never matching patterns or other sites. */
export function projectPageSettings(settings: Settings, urls?: string | readonly string[]): SettingsProjectionV1 {
    const projection = projectSettings(settings)
    if (!urls) return projection
    const override = resolveFrameSiteOverrides(typeof urls === 'string' ? [urls] : urls, settings.sites.overrides, settings.actions.map(action => action.id))
    projection.translation = {
        ...projection.translation,
        sourceLanguage: override.sourceLanguage ?? projection.translation.sourceLanguage,
        targetLanguage: override.targetLanguage ?? projection.translation.targetLanguage,
    }
    const action = projection.actions.find(item => item.id === override.actionId)
    if (action) projection.pageAction = action
    if (override.model) {
        const { providerId, modelId } = override.model
        const provider = settings.providers.find(item => item.id === providerId)
        projection.hasDefaultProvider = true
        projection.defaultProviderId = providerId
        projection.defaultModelId = modelId
        if (provider) projection.defaultProviderName = provider.name
        else delete projection.defaultProviderName
        // A deleted target keeps its IDs, so even a request that ignores the flag is refused rather than redirected.
        projection.pageModel = provider?.models.some(item => item.id === modelId) ? 'set' : 'missing'
    }
    return projection
}

/** Settings unreadable: the page stays usable so the card can explain the problem; every card preference is at its default. */
const FAIL_OPEN_POLICY: SitePolicyPayload = {
    enabled: true, theme: 'system', locale: 'en', inputControls: true, autoOpen: false, highlight: false,
    appearance: { fontSize: 'default', density: 'comfortable', accentColor: null },
    card: { layout: 'standard', startPinned: false, placement: 'selection' },
}

/**
 * Answers `site-policy.get` with the page policy: is the sender's page enabled for selection translation, which theme
 * and which interface language should it use, do selections inside text controls count, does a pointer selection open
 * the card at once, how does the card look and where does it open, and are saved words marked? The page origin comes
 * from `sender.url`; a bounded pathname hint follows SPA navigation. The reply holds booleans, enums and the remembered
 * card position, so neither the rule list nor the matcher ever reaches a page. `auto` is resolved here against the
 * browser UI language, so pages never see the setting itself. Only content scripts on http(s) pages are answered;
 * extension pages get no reply. When settings cannot be read the page stays enabled with the defaults above (fail-open)
 * so the Quick UI can still surface CONFIG_INVALID the way it does today; an unreadable position only drops the
 * position. Until the user has agreed to where their data goes every page is off.
 */
export function createSitePolicyHandler(deps: { extensionId: string; frames: FrameContextReader; settings: Pick<SettingsRepository, 'load'>; position: Pick<QuickCardPositionRepository, 'load'>; accepted: () => Promise<boolean>; uiLanguage?: () => string; log?: DiagnosticLogger }) {
    const log = deps.log ?? silentDiagnostics
    const uiLanguage = deps.uiLanguage ?? (() => 'en')
    const loadPosition = (): Promise<QuickCardPosition | undefined> => deps.position.load().catch((error: unknown) => {
        log({ event: 'quick-card.position-unreadable', detail: error instanceof Error ? error.name : 'unknown' })
        return undefined
    })
    return (raw: unknown, sender: MessageSenderInfo): Promise<RuntimeResponseV1> | undefined => {
        const parsed = runtimeRequestV1Schema.safeParse(raw)
        if (!parsed.success || parsed.data.type !== 'site-policy.get') return undefined
        if (!isWebPageContentScript(sender, deps.extensionId)) return undefined
        return Promise.all([deps.frames.resolveSender(sender, parsed.data.payload?.path), deps.accepted()]).then(([context, accepted]): RuntimeResponseV1 | Promise<RuntimeResponseV1> => {
            if (!context || !accepted) return { version: 1, type: 'site-policy', payload: { ...FAIL_OPEN_POLICY, enabled: false, autoOpen: false } }
            return Promise.all([deps.settings.load(), loadPosition()]).then(
            ([settings, position]): RuntimeResponseV1 => ({ version: 1, type: 'site-policy', payload: {
                ...resolveFrameSitePolicy(context.policyUrls, settings.sites, settings.selection),
                theme: resolveFrameSiteOverrides(context.policyUrls, settings.sites.overrides).theme ?? settings.appearance.theme,
                locale: resolveLocale(settings.appearance.language, uiLanguage()),
                highlight: settings.vocabulary.highlight,
                appearance: appearancePreferencesSchema.parse(settings.appearance),
                card: { ...settings.quickCard, ...(position ? { position } : {}) },
            } }),
            (error: unknown): RuntimeResponseV1 => {
                log({ event: 'site-policy.fallback', detail: error instanceof Error ? error.name : 'unknown' })
                return { version: 1, type: 'site-policy', payload: FAIL_OPEN_POLICY }
            },
            )
        })
    }
}
