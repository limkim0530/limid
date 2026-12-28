import { LANGUAGE_NAMES } from '@limid/core'
import { describe, expect, it } from 'vitest'
import { describeError, failureText, warningText } from './describe-error'
import { formatRelativeTime } from './format-time'
import { languageName, languageOptions } from './language-names'
import { commonMessages } from './messages/common'
import { createTranslator } from './translator'

const en = createTranslator('en', commonMessages)
const zh = createTranslator('zh-CN', commonMessages)

describe('languageName', () => {
    it('reuses the Core prompt names for English and a full local table for Simplified Chinese', () => {
        expect(languageName('zh-Hans', 'en')).toBe('Simplified Chinese')
        expect(languageName('zh-Hans', 'zh-CN')).toBe('简体中文')
        expect(languageName('zh', 'en')).toBe('Chinese')
        expect(languageName('zh', 'zh-CN')).toBe('中文')
        expect(languageName('lzh', 'zh-CN')).toBe('文言文')
        expect(languageName('auto', 'en')).toBe('Auto-detect')
        expect(languageName('auto', 'zh-CN')).toBe('自动检测')
        for (const code of Object.keys(LANGUAGE_NAMES)) expect(languageName(code, 'zh-CN'), code).not.toBe(code)
        expect(languageName('ZH-HANS', 'zh-CN')).toBe('简体中文')
        expect(languageName('xx-YY', 'en')).toBe('xx-YY')
        expect(languageName('xx-YY', 'zh-CN')).toBe('xx-YY')
        expect(languageOptions('zh-CN').map(([code]) => code)).toEqual(Object.keys(LANGUAGE_NAMES))
    })
})

describe('describeError', () => {
    it('prefers a known sub-code, then the code-level sentence with its parameters, then the raw message', () => {
        expect(describeError({ code: 'CONFIG_INVALID', message: 'raw', retryable: false, reason: 'model-gone' }, zh)).toMatchObject({ title: '需要设置', text: '所选的模型已不存在，请选择一个已配置的模型。' })
        expect(describeError({ code: 'CONFIG_INVALID', message: 'raw detail', retryable: false, reason: 'future-code' }, zh).text).toBe('raw detail')
        expect(describeError({ code: 'CONFIG_INVALID', message: 'raw detail', retryable: false }, en).text).toBe('raw detail')
        expect(describeError({ code: 'RATE_LIMITED', message: 'x', retryable: true, retryAfter: 4 }, zh).text).toBe('提供方正在限制请求频率，请在 4 秒后重试。')
        expect(describeError({ code: 'RATE_LIMITED', message: 'x', retryable: true }, en).text).toBe('The provider is rate limiting requests.')
        expect(describeError({ code: 'PROVIDER_UNAVAILABLE', message: 'x', retryable: true, status: 503 }, en).text).toBe('The provider is temporarily unavailable (HTTP 503).')
        expect(describeError({ code: 'UNKNOWN', message: 'raw', retryable: false }, en).text).toBe('raw')
        expect(describeError({ code: 'AUTH_INVALID', message: 'raw', retryable: false }, zh)).toMatchObject({ title: 'API 密钥无效', text: '提供方拒绝了这个 API 密钥。' })
    })

    it('localizes carried public errors and hides raw Error messages', () => {
        expect(failureText({ error: { code: 'STORAGE_FAILED', message: 'raw', retryable: true, reason: 'vocabulary-full' } }, zh, 'fallback')).toBe('生词本已满，请删除一些条目后再收藏。')
        expect(failureText(new Error('Bearer sk-secret'), zh, '无法删除')).toBe('无法删除')
        expect(failureText(undefined, en, 'fallback')).toBe('fallback')
    })

    it('localizes capability warnings with their bounds', () => {
        expect(warningText({ reason: 'temperature-out-of-range', message: 'raw', min: 0, max: 2 }, zh)).toBe('温度必须介于 0 和 2 之间。')
        expect(warningText({ reason: 'reasoning-effort-value', message: 'raw', value: 'xhigh' }, en)).toBe('Effort “xhigh” is not accepted by this model; the provider default is used.')
        expect(warningText({ message: 'raw' }, en)).toBe('raw')
        expect(warningText({ reason: 'unknown-reason', message: 'raw' }, en)).toBe('raw')
    })
})

describe('formatRelativeTime', () => {
    const now = Date.UTC(2026, 8, 10, 12, 0, 0)
    it('formats recent times in the interface language and older ones as a locale date', () => {
        expect(formatRelativeTime(now - 10_000, now, en)).toBe('just now')
        expect(formatRelativeTime(now - 60_000, now, en)).toBe('1 min ago')
        expect(formatRelativeTime(now - 5 * 60_000, now, zh)).toBe('5 分钟前')
        expect(formatRelativeTime(now - 3 * 3_600_000, now, en)).toBe('3 h ago')
        expect(formatRelativeTime(now - 2 * 86_400_000, now, zh)).toBe('2 天前')
        expect(formatRelativeTime(now - 30 * 86_400_000, now, en)).toBe(new Date(now - 30 * 86_400_000).toLocaleDateString('en'))
        expect(formatRelativeTime(now - 30 * 86_400_000, now, zh)).toBe(new Date(now - 30 * 86_400_000).toLocaleDateString('zh-CN'))
    })
})
