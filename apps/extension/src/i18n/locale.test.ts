import { LOCALES } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { isLocale, resolveLocale } from './locale'

describe('locale', () => {
    it('mirrors the contracts LOCALES list', () => {
        for (const locale of LOCALES) expect(isLocale(locale)).toBe(true)
        expect(isLocale('zh')).toBe(false)
        expect(isLocale('en-US')).toBe(false)
        expect(isLocale(undefined)).toBe(false)
    })

    it('resolves auto to zh-CN for Simplified Chinese tags and to en otherwise', () => {
        for (const tag of ['zh', 'zh-CN', 'zh-cn', 'zh_CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN']) expect(resolveLocale('auto', tag)).toBe('zh-CN')
        for (const tag of ['en', 'en-US', 'zh-TW', 'zh-HK', 'zh-Hant', 'ja', '', undefined]) expect(resolveLocale('auto', tag)).toBe('en')
    })

    it('honours an explicit language regardless of the browser', () => {
        expect(resolveLocale('en', 'zh-CN')).toBe('en')
        expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN')
    })
})
