import { LANGUAGE_CODE_PATTERN, MAX_QUICK_CARD_OFFSET, PUBLIC_ERROR_CODES, QUICK_CARD_LAYOUTS, QUICK_CARD_PLACEMENTS, runtimeResponseV1Schema, settingsProjectionV1Schema, SPEECH_MAX_RATE, SPEECH_MIN_RATE, type RuntimeResponseV1, type SettingsProjectionV1 } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { CARD_LAYOUTS, CARD_PLACEMENTS, PAGE_CARD_MAX_OFFSET, PAGE_LANGUAGE_CODE_PATTERN, PAGE_PUBLIC_ERROR_CODES, PAGE_SPEECH_MAX_RATE, PAGE_SPEECH_MIN_RATE, parseRuntimeResponse, parseSettingsPortMessage, parseSettingsProjection } from './page-settings-parser'

const fullProjection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [], hasDefaultProvider: true, defaultProviderName: 'Provider', defaultProviderId: 'p', defaultModelId: 'm',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
    speech: { rate: 1.5, voices: [{ language: 'zh-Hans', voiceURI: 'preferred' }, { language: 'zh-hans', voiceURI: 'case-distinct' }] },
    rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, pageAction: { id: 'analyze', name: 'Analyze' }, pageModel: 'set',
}
const fullPolicy: RuntimeResponseV1 = { version: 1, type: 'site-policy', payload: {
    enabled: false, theme: 'dark', locale: 'zh-CN', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: false, autoOpen: false, highlight: true,
    card: { layout: 'compact', startPinned: false, placement: 'selection', position: { x: { edge: 'left', offset: 0 }, y: { edge: 'bottom', offset: 10000 } } },
} }
const fullError: RuntimeResponseV1 = { version: 1, type: 'error', payload: { error: {
    code: 'RATE_LIMITED', message: '', retryable: false, status: 429, reason: 'retry-after-0', retryAfter: 0,
} } }
const missing = Symbol('missing')
interface Case { label: string; raw: unknown; valid: boolean }

/** Negative fixtures change exactly one field of an otherwise complete current message. */
function changed(raw: unknown, path: string, value: unknown): unknown {
    const copy = structuredClone(raw) as Record<string, unknown>
    const keys = path.split('.')
    let target = copy
    for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>
    const key = keys.at(-1)!
    if (value === missing) Reflect.deleteProperty(target, key)
    else target[key] = value
    return copy
}
function fieldCases(base: unknown, paths: string[]): Case[] {
    return paths.flatMap((path) => [missing, undefined, null, 12345].map((value, index) => ({ label: `${path} invalid ${index}`, raw: changed(base, path, value), valid: false })))
}
function variants(base: unknown, path: string, values: unknown[], valid: boolean): Case[] {
    return values.map((value, index) => ({ label: `${path} ${valid ? 'valid' : 'invalid'} boundary ${index}`, raw: changed(base, path, value), valid }))
}
function plain(raw: unknown): unknown {
    if (Array.isArray(raw)) return (raw as unknown[]).map(plain)
    if (typeof raw !== 'object' || raw === null) return raw
    return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined).map(([key, value]) => [key, plain(value)]))
}
function withUnknowns(raw: unknown): unknown {
    if (Array.isArray(raw)) return (raw as unknown[]).map(withUnknowns)
    if (typeof raw !== 'object' || raw === null) return raw
    return { ...Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, withUnknowns(value)])), syntheticExtra: { apiKey: 'extra-only' } }
}
function freeze(raw: unknown): void {
    if (typeof raw !== 'object' || raw === null) return
    for (const value of Object.values(raw)) freeze(value)
    Object.freeze(raw)
}
const voices = (count: number) => Array.from({ length: count }, (_, index) => ({ language: `en-${String(index).padStart(2, '0')}`, voiceURI: 'voice' }))

const projectionCases: Case[] = [
    { label: 'complete non-default projection', raw: fullProjection, valid: true },
    { label: 'deep unknown projection fields', raw: withUnknowns(fullProjection), valid: true },
    ...[undefined, null, [], {}, false, 'settings'].map((raw, index) => ({ label: `invalid projection root ${index}`, raw, valid: false })),
    ...fieldCases(fullProjection, ['version', 'hasDefaultProvider', 'translation', 'translation.sourceLanguage', 'translation.targetLanguage', 'speech', 'speech.voices', 'speech.voices.0.language', 'speech.voices.0.voiceURI', 'rendering', 'rendering.markdown', 'pageAction.id', 'pageAction.name']),
    ...variants(fullProjection, 'speech.rate', [missing, undefined, null, '1', NaN, Infinity, -Infinity, 0.499, 2.001], false),
    ...variants(fullProjection, 'speech.rate', [0.5, 1, 2], true),
    ...variants(fullProjection, 'speech.voices', [[], voices(100)], true),
    ...variants(fullProjection, 'speech.voices', [voices(101), [null], [[]], [{ language: 'en', voiceURI: 'a' }, { language: 'en', voiceURI: 'b' }]], false),
    ...variants(fullProjection, 'speech.voices.0.voiceURI', ['', 'v'.repeat(501)], false),
    ...variants(fullProjection, 'speech.voices.0.voiceURI', ['v'.repeat(500)], true),
    ...variants(fullProjection, 'translation.sourceLanguage', ['auto', 'zzz', 'en-12345678', 'en-abcdefgh-abcdefgh-abcdefgh-abcde'], true),
    ...variants(fullProjection, 'translation.targetLanguage', ['auto', 'zzz', 'en-12345678', 'en-abcdefgh-abcdefgh-abcdefgh-abcde'], true),
    ...variants(fullProjection, 'translation.sourceLanguage', ['', 'a', 'EN', 'en-123456789', 'en_Us', ' en', 'en ', 'en-abcdefgh-abcdefgh-abcdefgh-abcdef'], false),
    ...variants(fullProjection, 'translation.targetLanguage', ['und', 'EN', 'en-123456789', 'en-abcdefgh-abcdefgh-abcdefgh-abcdef'], false),
    ...variants(fullProjection, 'hasDefaultProvider', [true, false], true),
    ...variants(fullProjection, 'rendering.markdown', [true, false], true),
    ...variants(fullProjection, 'pageAction', [missing, undefined], true),
    ...variants(fullProjection, 'pageModel', [missing, undefined, 'missing'], true),
    ...variants(fullProjection, 'pageModel', [null, true, '', 'gone', {}], false),
    ...variants(fullProjection, 'pageAction', [null, false, [], {}], false),
    ...variants(fullProjection, 'pageAction.id', ['', 'i'.repeat(65)], false),
    ...variants(fullProjection, 'pageAction.id', ['i'.repeat(64)], true),
    ...variants(fullProjection, 'pageAction.name', ['', 'n'.repeat(101)], false),
    ...variants(fullProjection, 'pageAction.name', ['n'.repeat(100)], true),
    ...(['defaultProviderName', 'defaultProviderId', 'defaultModelId'] as const).flatMap((path, index) => {
        const max = [100, 64, 200][index]!
        return [...variants(fullProjection, path, [missing, undefined, '', 'x'.repeat(max), '🧪'.repeat(max)], true), ...variants(fullProjection, path, [null, false, 1, 'x'.repeat(max + 1), '🧪'.repeat(max + 1)], false)]
    }),
    ...variants(fullProjection, 'defaultProviderName', ['🧪'.repeat(50)], true),
    ...variants(fullProjection, 'defaultProviderName', ['\uD800'.repeat(100)], true),
    ...variants(fullProjection, 'defaultProviderName', ['\uD800'.repeat(101)], false),
    ...variants(fullProjection, 'speech.voices.0.voiceURI', ['🧪'.repeat(500)], true),
    ...variants(fullProjection, 'speech.voices.0.voiceURI', ['🧪'.repeat(501)], false),
    ...variants(fullProjection, 'pageAction.id', ['🧪'.repeat(64)], true),
    ...variants(fullProjection, 'pageAction.id', ['🧪'.repeat(65)], false),
    ...variants(fullProjection, 'pageAction.name', ['🧪'.repeat(100)], true),
    ...variants(fullProjection, 'pageAction.name', ['🧪'.repeat(101)], false),
    { label: 'has provider with all three optional identities missing', raw: { version: 1, revision: 0, actions: [], hasDefaultProvider: true, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en' }, speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }, valid: true },
]

const responseCases: Case[] = [
    { label: 'complete projection response', raw: { version: 1, type: 'settings.projection', payload: fullProjection }, valid: true },
    { label: 'complete policy with position under selection placement', raw: fullPolicy, valid: true },
    { label: 'deep unknown policy fields', raw: withUnknowns(fullPolicy), valid: true },
    ...fieldCases(fullPolicy, ['version', 'type', 'payload', 'payload.enabled', 'payload.theme', 'payload.locale', 'payload.inputControls', 'payload.autoOpen', 'payload.card', 'payload.card.layout', 'payload.card.startPinned', 'payload.card.placement', 'payload.card.position.x', 'payload.card.position.y', 'payload.card.position.x.edge', 'payload.card.position.y.edge']),
    ...variants(fullPolicy, 'payload.theme', ['system', 'light', 'dark'], true),
    ...fieldCases(fullPolicy, ['payload.appearance', 'payload.appearance.fontSize', 'payload.appearance.density']),
    ...variants(fullPolicy, 'payload.appearance.fontSize', ['default', 'large'], true),
    ...variants(fullPolicy, 'payload.appearance.fontSize', ['Large', '125%', 'small'], false),
    ...variants(fullPolicy, 'payload.appearance.density', ['comfortable', 'compact'], true),
    ...variants(fullPolicy, 'payload.appearance.density', ['Compact', 'default', 'dense'], false),
    ...variants(fullPolicy, 'payload.appearance.accentColor', [null, '#000000', '#ffffff', '#AbCdEf'], true),
    ...variants(fullPolicy, 'payload.appearance.accentColor', [missing, undefined, false, [], {}, '#abc', '#abcdef00', 'red', '#abcdef\n', '#ABCDEF ', '＃123456'], false),
    ...variants(fullPolicy, 'payload.theme', ['neon', 'LIGHT', ''], false),
    ...variants(fullPolicy, 'payload.locale', ['en', 'zh-CN'], true),
    ...variants(fullPolicy, 'payload.locale', ['auto', 'fr', 'zh-cn', ''], false),
    ...variants(fullPolicy, 'payload.card.layout', ['standard', 'compact'], true),
    ...variants(fullPolicy, 'payload.card.layout', ['mini', ''], false),
    ...variants(fullPolicy, 'payload.card.placement', ['selection', 'remembered'], true),
    ...variants(fullPolicy, 'payload.card.placement', ['corner', ''], false),
    ...variants(fullPolicy, 'payload.card.position', [missing, undefined], true),
    ...variants(fullPolicy, 'payload.card.position', [null, [], {}, false, 'corner'], false),
    ...variants(fullPolicy, 'payload.card.position.x.edge', ['left', 'right'], true),
    ...variants(fullPolicy, 'payload.card.position.y.edge', ['top', 'bottom'], true),
    ...variants(fullPolicy, 'payload.card.position.x.edge', ['top', 'bottom', ''], false),
    ...variants(fullPolicy, 'payload.card.position.y.edge', ['left', 'right', ''], false),
    ...['x', 'y'].flatMap((axis) => [
        ...variants(fullPolicy, `payload.card.position.${axis}.offset`, [0, 10000], true),
        ...variants(fullPolicy, `payload.card.position.${axis}.offset`, [missing, undefined, null, '0', -1, 0.5, 10001, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1], false),
    ]),
    ...['payload.enabled', 'payload.inputControls', 'payload.autoOpen', 'payload.card.startPinned'].flatMap((path) => variants(fullPolicy, path, [true, false], true)),
    { label: 'ok drops arbitrary attached payload', raw: { version: 1, type: 'ok', payload: { apiKey: 'extra-only' } }, valid: true },
    { label: 'removed permission result', raw: { version: 1, type: 'permission.result', payload: { granted: false, origin: '' } }, valid: false },
    { label: 'complete safe error with false and zero', raw: fullError, valid: true },
    ...fieldCases(fullError, ['payload', 'payload.error', 'payload.error.code', 'payload.error.message', 'payload.error.retryable']),
    ...variants(fullError, 'payload.error.code', [...PUBLIC_ERROR_CODES], true),
    ...variants(fullError, 'payload.error.code', ['NEW_ERROR', 'unknown', ''], false),
    ...variants(fullError, 'payload.error.message', ['', 'm'.repeat(500)], true),
    ...variants(fullError, 'payload.error.message', ['m'.repeat(501)], false),
    ...variants(fullError, 'payload.error.message', ['🧪'.repeat(500)], true),
    ...variants(fullError, 'payload.error.message', ['🧪'.repeat(501)], false),
    ...variants(fullError, 'payload.error.retryable', [true, false], true),
    ...variants(fullError, 'payload.error.status', [missing, undefined, 100, 599], true),
    ...variants(fullError, 'payload.error.status', [null, '200', 99, 600, 200.5, NaN, Infinity], false),
    ...variants(fullError, 'payload.error.reason', [missing, undefined, 'a', 'a'.repeat(64), '0-error'], true),
    ...variants(fullError, 'payload.error.reason', [null, 1, '', 'UPPER', 'space here', 'a_b', 'a'.repeat(65)], false),
    ...variants(fullError, 'payload.error.retryAfter', [missing, undefined, 0, Number.MAX_SAFE_INTEGER], true),
    ...variants(fullError, 'payload.error.retryAfter', [null, '0', -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1], false),
    { label: 'deep unknown error fields', raw: withUnknowns(fullError), valid: true },
    ...[null, undefined, [], {}, false, 'ok', { version: 1, type: 'new-response' }, { version: 2, type: 'ok' }, { version: '1', type: 'ok' }].map((raw, index) => ({ label: `invalid response envelope ${index}`, raw, valid: false })),
]

describe('page settings parser matches the complete current Contracts domain', () => {
    it('does not put visual preferences into the display/defaults projection or Port', () => {
        const raw = { ...fullProjection, appearance: { fontSize: 'large', density: 'compact', accentColor: '#ff0000' } }
        expect(parseSettingsProjection(raw)).toEqual(fullProjection)
        expect(parseSettingsPortMessage({ version: 1, type: 'settings.projection', payload: raw })).toEqual({ version: 1, type: 'settings.projection', payload: fullProjection })
    })
    it('keeps the local enums, ranges and pattern equal to the runtime Schema constants', () => {
        expect(CARD_LAYOUTS).toEqual(QUICK_CARD_LAYOUTS)
        expect(CARD_PLACEMENTS).toEqual(QUICK_CARD_PLACEMENTS)
        expect(PAGE_CARD_MAX_OFFSET).toBe(MAX_QUICK_CARD_OFFSET)
        expect(PAGE_SPEECH_MIN_RATE).toBe(SPEECH_MIN_RATE)
        expect(PAGE_SPEECH_MAX_RATE).toBe(SPEECH_MAX_RATE)
        expect(PAGE_LANGUAGE_CODE_PATTERN.source).toBe(LANGUAGE_CODE_PATTERN.source)
        expect(PAGE_LANGUAGE_CODE_PATTERN.flags).toBe(LANGUAGE_CODE_PATTERN.flags)
        expect(PAGE_PUBLIC_ERROR_CODES).toEqual(PUBLIC_ERROR_CODES)
    })

    it.each(projectionCases)('$label', ({ raw, valid }) => {
        const schema = settingsProjectionV1Schema.safeParse(raw)
        expect(schema.success).toBe(valid)
        const parsed = parseSettingsProjection(raw)
        if (schema.success) expect(parsed).toEqual(plain(schema.data))
        else expect(parsed).toBeUndefined()
        const port = parseSettingsPortMessage({ version: 1, type: 'settings.projection', payload: raw })
        expect(port).toEqual(parsed === undefined ? undefined : { version: 1, type: 'settings.projection', payload: parsed })
        const response = { version: 1, type: 'settings.projection', payload: raw }
        expect(runtimeResponseV1Schema.safeParse(response).success).toBe(valid)
        expect(parseRuntimeResponse(response)).toEqual(port)
    })

    it.each(responseCases)('$label', ({ raw, valid }) => {
        const schema = runtimeResponseV1Schema.safeParse(raw)
        expect(schema.success).toBe(valid)
        const parsed = parseRuntimeResponse(raw)
        if (schema.success) expect(parsed).toEqual(plain(schema.data))
        else expect(parsed).toBeUndefined()
    })

    it('accepts the vocabulary signal with a new envelope and rejects every other Port branch', () => {
        const raw = { version: 1, type: 'vocabulary.changed', payload: { apiKey: 'extra-only' } }
        expect(parseSettingsPortMessage(raw)).toEqual({ version: 1, type: 'vocabulary.changed' })
        expect(parseSettingsPortMessage(raw)).not.toBe(raw)
        for (const value of [fullPolicy, fullError, { version: 1, type: 'ok' }, { version: 1, type: 'other' }, { version: 2, type: 'vocabulary.changed' }, [], null]) expect(parseSettingsPortMessage(value)).toBeUndefined()
    })

    it('omits explicit undefined optionals without changing any otherwise legal value', () => {
        const raw = { version: 1, revision: 0, actions: [], hasDefaultProvider: true, defaultProviderId: undefined, defaultProviderName: '', defaultModelId: undefined, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en' }, speech: { rate: 0.5, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, pageAction: undefined }
        const result = parseSettingsProjection(raw)
        expect(result).toEqual({ version: 1, revision: 0, actions: [], hasDefaultProvider: true, defaultProviderName: '', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en' }, speech: { rate: 0.5, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } })
        expect(result).not.toHaveProperty('defaultProviderId')
        expect(result).not.toHaveProperty('defaultModelId')
        expect(result).not.toHaveProperty('pageAction')
    })

    it('never changes frozen inputs or shares their nested objects with either parsed copy', () => {
        const raw = withUnknowns(fullProjection)
        const before = structuredClone(raw)
        freeze(raw)
        const first = parseSettingsProjection(raw)!
        const second = parseSettingsProjection(raw)!
        expect(raw).toEqual(before)
        expect(first).toEqual(fullProjection)
        expect(first).not.toBe(second)
        expect(first.translation).not.toBe(second.translation)
        expect(first.speech.voices).not.toBe(second.speech.voices)
        expect(first.speech.voices[0]).not.toBe(second.speech.voices[0])
        expect(first.pageAction).not.toBe(second.pageAction)
        first.speech.voices[0]!.voiceURI = 'changed copy'
        first.rendering.markdown = true
        expect(second).toEqual(fullProjection)
        expect(raw).toEqual(before)
        freeze(fullPolicy)
        const a = parseRuntimeResponse(fullPolicy)!
        const b = parseRuntimeResponse(fullPolicy)!
        if (a.type !== 'site-policy' || b.type !== 'site-policy') throw new Error('Expected policy')
        a.payload.card.position!.x.offset = 1
        expect(b).toEqual(fullPolicy)
    })
})
