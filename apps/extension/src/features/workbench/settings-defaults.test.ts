import { projectWorkbenchSettings, type WorkbenchSettings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { differsFromSettings, settingsDefaults } from './settings-defaults'
import { workbenchForm } from './snapshot'

const settings = (): WorkbenchSettings => projectWorkbenchSettings(structuredClone(TEST_SETTINGS))
const matching = (config: WorkbenchSettings) => workbenchForm({ text: 'Keep this text.', actionId: 'polish', ...settingsDefaults(config) })

describe('explicit workbench defaults', () => {
    it('uses the global default provider and its configured default model, even when another selection is valid', () => {
        const config = settings()
        config.providers.push({ id: 'other', name: 'Other', defaultModelId: 'preferred', models: [{ id: 'first' }, { id: 'preferred' }] })
        config.defaultProviderId = 'other'
        const form = { ...matching(settings()), actionId: 'polish' }
        expect(differsFromSettings(form, config)).toBe(true)
        expect(settingsDefaults(config)).toMatchObject({ providerId: 'other', modelId: 'preferred' })
        expect(differsFromSettings(matching(config), config)).toBe(false)
    })

    it('falls back to the first configured provider/model and exposes absent defaults without borrowing a task selection', () => {
        const config = settings()
        config.defaultProviderId = 'deleted'
        config.providers[0]!.defaultModelId = 'deleted'
        expect(settingsDefaults(config)).toMatchObject({ providerId: 'p1', modelId: 'gpt-4o-mini' })
        config.providers[0]!.models = []
        expect(settingsDefaults(config)).toMatchObject({ providerId: 'p1', modelId: undefined })
        config.providers = []
        expect(settingsDefaults(config)).toMatchObject({ providerId: undefined, modelId: undefined })
        expect(differsFromSettings(matching(config), config)).toBe(false)
    })

    it.each(['sourceLanguage', 'targetLanguage', 'providerId', 'modelId'] as const)('detects a manually changed %s without a settings notification', key => {
        const config = settings(), form = matching(config)
        expect(differsFromSettings({ ...form, [key]: key === 'sourceLanguage' ? 'en' : key === 'targetLanguage' ? 'ja' : 'other' }, config)).toBe(true)
    })

    it('compares automatic target values and clears them for a fixed target', () => {
        const config = settings()
        config.translation.targetLanguage = 'auto'
        const form = matching(config)
        config.translation.autoTargets = { first: 'ja', second: 'fr' }
        expect(differsFromSettings(form, config)).toBe(true)
        expect(settingsDefaults(config).autoTargets).toEqual({ first: 'ja', second: 'fr' })
        config.translation.targetLanguage = 'zh-Hans'
        const fixed = matching(config)
        config.translation.autoTargets = { first: 'en', second: 'de' }
        expect(differsFromSettings(fixed, config)).toBe(false)
        expect(settingsDefaults(config).autoTargets).toBeUndefined()
        expect(workbenchForm({ ...form, ...settingsDefaults(config) }).autoTargets).toBeUndefined()
    })

    it('ignores unrelated preferences, identities, names, text, actions and lookup identity', () => {
        const config = settings(), form = matching(config)
        config.revision += 1
        config.appearance = { ...config.appearance, theme: 'dark', language: 'zh-CN', fontSize: 'large' }
        config.speech = { rate: 1.5, voices: [] }
        config.rendering.markdown = !config.rendering.markdown
        config.providers[0]!.name = 'Renamed provider'
        expect(differsFromSettings({ ...form, text: 'Other text', actionId: 'translate', contextualLookup: { start: 0, end: 5 } }, config)).toBe(false)
        expect(differsFromSettings({ ...form, wordLookup: 'details', lookupSourceLanguage: 'en' }, structuredClone(config))).toBe(false)
    })
})
