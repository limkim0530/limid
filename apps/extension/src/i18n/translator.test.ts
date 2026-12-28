import { describe, expect, it } from 'vitest'
import { createTranslator, formatMessage, tokenizeMessage, type CatalogSet, type Messages } from './translator'

const en = {
    plain: 'Hello',
    greet: 'Hello, {name}!',
    entries: { one: '{count} entry', other: '{count} entries' },
    braces: 'Use {{text}} here',
    shortcut: '{key} opens it.',
} as const
const zhCN: Messages<typeof en> = {
    plain: '你好',
    greet: '你好，{name}！',
    entries: { other: '{count} 条' },
    braces: '这里用 {{text}}',
    shortcut: '{key} 打开。',
}
const catalog: CatalogSet<typeof en> = { en, 'zh-CN': zhCN }

describe('formatMessage', () => {
    it('replaces placeholders and leaves unknown ones and double braces alone', () => {
        expect(formatMessage('Hello, {name}!', { name: 'Ada' })).toBe('Hello, Ada!')
        expect(formatMessage('{a} + {b}', { a: 1, b: 2 })).toBe('1 + 2')
        expect(formatMessage('Keep {missing}', {})).toBe('Keep {missing}')
        expect(formatMessage('Use {{text}}', { text: 'x' })).toBe('Use {x}')
        expect(formatMessage('Use {{text}}')).toBe('Use {{text}}')
    })

    it('tokenizes literals and placeholders in order', () => {
        expect(tokenizeMessage('{a} and {b}.')).toEqual([{ placeholder: 'a' }, { literal: ' and ' }, { placeholder: 'b' }, { literal: '.' }])
        expect(tokenizeMessage('none')).toEqual([{ literal: 'none' }])
    })
})

describe('createTranslator', () => {
    it('translates by locale with the English catalog as fallback for a missing key', () => {
        const zh = createTranslator('zh-CN', catalog)
        expect(zh.t('plain')).toBe('你好')
        expect(zh.t('greet', { name: 'Ada' })).toBe('你好，Ada！')
        const partial: CatalogSet<typeof en> = { en, 'zh-CN': { ...zhCN, plain: undefined as unknown as string } }
        expect(createTranslator('zh-CN', partial).t('plain')).toBe('Hello')
        expect(createTranslator('en', catalog).t('unknown' as 'plain')).toBe('unknown')
    })

    it('picks plural branches with Intl.PluralRules per locale', () => {
        const english = createTranslator('en', catalog)
        expect(english.t('entries', { count: 1 })).toBe('1 entry')
        expect(english.t('entries', { count: 0 })).toBe('0 entries')
        expect(english.t('entries', { count: 12 })).toBe('12 entries')
        const chinese = createTranslator('zh-CN', catalog)
        expect(chinese.t('entries', { count: 1 })).toBe('1 条')
        expect(chinese.t('entries', { count: 5 })).toBe('5 条')
    })

    it('reports known keys and splices nodes with rich()', () => {
        const english = createTranslator('en', catalog)
        expect(english.has('plain')).toBe(true)
        expect(english.has('nope')).toBe(false)
        const node = { kbd: 'Alt' }
        expect(english.rich('shortcut', { key: node })).toEqual([node, ' opens it.'])
        expect(english.rich('greet', { name: 'Ada' })).toEqual(['Hello, ', 'Ada', '!'])
        expect(english.rich('plain', {})).toEqual(['Hello'])
    })
})
