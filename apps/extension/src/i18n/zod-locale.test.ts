import { DEFAULT_SETTINGS, settingsSchema } from '@limid/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod/mini'
import { configureZodLocale, resetZodLocale } from './zod-locale'

/**
 * zod's own issue messages follow the interface language on the Options page. Only messages without a `params.reason`
 * are affected: custom refinements keep their English text and are worded by sub-code elsewhere.
 */
afterEach(() => {
    resetZodLocale()
    z.config({ localeError: undefined })
})

const issue = () => z.string().check(z.minLength(3)).safeParse('ab').error?.issues[0]

describe('configureZodLocale', () => {
    it('installs English or Simplified Chinese messages and switches between them', () => {
        configureZodLocale('en')
        expect(issue()?.message).toBe('Too small: expected string to have >=3 characters')
        configureZodLocale('zh-CN')
        expect(issue()?.message).toBe('数值过小：期望 string >=3 字符')
        configureZodLocale('en')
        expect(issue()?.message).toBe('Too small: expected string to have >=3 characters')
    })

    it('leaves custom refinement messages and their sub-codes untouched', () => {
        configureZodLocale('zh-CN')
        const result = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, actions: [{ outputRenderingFormat: 'inherit' as const, id: 'x', kind: 'custom', name: 'X', systemTemplate: 's', userTemplate: '{{text}}', overrides: [] }] })
        expect(result.success).toBe(false)
        const custom = result.error?.issues.find((item) => (item as { params?: { reason?: string } }).params?.reason === 'translate-action-required')
        expect(custom?.message).toBe('The Translate action must be retained.')
    })
})
