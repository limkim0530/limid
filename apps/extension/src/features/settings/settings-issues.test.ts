import { settingsSchema, type Settings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { optionsMessages } from '../../i18n/messages/options'
import { createTranslator } from '../../i18n/translator'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { collectSettingsIssues, remainingSettingsIssues, settingsIssueText } from './settings-issues'

type Provider = Settings['providers'][number]
const provider = (patch: Partial<Provider> = {}): Provider => ({ ...structuredClone(TEST_SETTINGS.providers[0]!), id: 'mine', ...patch })
const model = (id: string, patch: Partial<Provider['models'][number]> = {}): Provider['models'][number] => ({ id, generationPreferences: { reasoning: { mode: 'provider-default' } }, ...patch })
const withProvider = (patch: Partial<Provider>): Settings => ({ ...structuredClone(TEST_SETTINGS), providers: [...structuredClone(TEST_SETTINGS.providers), provider(patch)] })
const collect = (settings: Settings) => {
    const parsed = settingsSchema.safeParse(settings)
    return parsed.success ? [] : collectSettingsIssues(parsed.error.issues, settings)
}
const lines = (settings: Settings, locale: 'en' | 'zh-CN' = 'en') => {
    const t = createTranslator(locale, optionsMessages)
    return collect(settings).map(issue => [issue.field, settingsIssueText(issue, t)])
}

describe('settings issues', () => {
    it('reports a blank model ID once, although the default model is blank with it', () => {
        const blank = withProvider({ defaultModelId: '', models: [model('')] })
        expect(lines(blank)).toEqual([['providers.mine.models.0.id', 'Enter a model ID.']])
        expect(lines(blank, 'zh-CN')).toEqual([['providers.mine.models.0.id', '请填写模型 ID。']])
        expect(collect(blank)[0]).toMatchObject({ model: 0, location: { destination: 'providers', index: TEST_SETTINGS.providers.length } })
        expect(lines(withProvider({ defaultModelId: ' ', models: [model(' ')] }))).toEqual([['providers.mine.models.0.id', 'Enter a model ID.']])
    })

    it('keeps the default model of a provider whose models are fine', () => {
        expect(lines(withProvider({ defaultModelId: 'gone', models: [model('here')] })).map(([field]) => field)).toEqual(['providers.mine.defaultModelId'])
    })

    it('names what is missing and the limit of a number', () => {
        expect(lines(withProvider({ name: ' ', baseUrl: '' }))).toEqual([['providers.mine.name', 'Enter a provider name.'], ['providers.mine.baseUrl', 'Enter a Base URL.']])
        expect(lines({ ...TEST_SETTINGS, history: { ...TEST_SETTINGS.history, maxItems: 50 } })).toEqual([['history.maxItems', 'Enter 100 or more.']])
        expect(lines(withProvider({ defaultModelId: 'a', models: [model('a', { generationPreferences: { reasoning: { mode: 'provider-default' }, temperature: 9 } })] })))
            .toEqual([['providers.mine.models.0.generationPreferences.temperature', 'Enter 2 or less.']])
    })

    it('puts repeated model IDs on the later model and leaves blank ones to their own line', () => {
        expect(lines(withProvider({ defaultModelId: 'a', models: [model('a'), model('b'), model('a ')] }))).toEqual([['providers.mine.models.2.id', optionsMessages.en['issue.model-ids-duplicate']]])
        expect(lines(withProvider({ defaultModelId: 'a', models: [model('a'), model(''), model('')] })).map(([field]) => field)).toEqual(['providers.mine.models.1.id', 'providers.mine.models.2.id'])
    })

    it('names an item by its ID, so a removed or moved item does not pass its problem on', () => {
        const before = withProvider({ defaultModelId: '', models: [model('')] })
        const found = collect(before)
        const moved: Settings = { ...before, providers: [...before.providers].reverse() }
        expect(remainingSettingsIssues(found, collect(moved))).toMatchObject([{ field: 'providers.mine.models.0.id', location: { index: 0 } }])
        const other: Settings = { ...before, providers: before.providers.map(item => item.id === 'mine' ? { ...item, id: 'other' } : item) }
        expect(collect(other)).toHaveLength(1)
        expect(remainingSettingsIssues(found, collect(other))).toEqual([])
    })
})
