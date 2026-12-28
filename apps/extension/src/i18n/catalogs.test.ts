import { LOCALES, PUBLIC_ERROR_CODES } from '@limid/contracts'
import { BACKUP_EXPORT_PROBLEMS } from '@limid/contracts/backup-snapshot'
import { describe, expect, it } from 'vitest'
import { contextualLookupMessages } from '../features/contextual-lookup/contextual-lookup-messages'
import { cardSizingMessages } from '../features/quick-translation/card-sizing-messages'
import { dictionaryMessages } from '../features/translation/dictionary-messages'
import { wordHoverMessages } from '../features/word-hover/word-hover-messages'
import { commonMessages } from './messages/common'
import { consentMessages } from './messages/consent'
import { kernelMessages } from './messages/kernel'
import { ocrMessages } from './messages/ocr'
import { optionsMessages } from './messages/options'
import { quickMessages } from './messages/quick'
import { regionCaptureMessages } from './messages/region-capture'
import { sidepanelMessages } from './messages/sidepanel'
import { workerMessages } from './messages/worker'
import type { Catalog, CatalogSet, Message } from './translator'

const catalogs: Record<string, CatalogSet<Catalog>> = {
    common: commonMessages,
    kernel: kernelMessages,
    ocr: ocrMessages,
    consent: consentMessages,
    options: optionsMessages,
    quick: quickMessages,
    regionCapture: regionCaptureMessages,
    sidepanel: sidepanelMessages,
    worker: workerMessages,
    dictionary: dictionaryMessages,
    contextualLookup: contextualLookupMessages,
    cardSizing: cardSizingMessages,
    wordHover: wordHoverMessages,
}

const secondaryLocales = LOCALES.filter((locale): locale is Exclude<(typeof LOCALES)[number], 'en'> => locale !== 'en')

function texts(message: Message): string[] {
    if (typeof message === 'string') return [message]
    return Object.values(message as unknown as Record<string, string | undefined>).filter((value): value is string => typeof value === 'string')
}

function placeholders(message: Message): string[] {
    return [...new Set(texts(message).flatMap((text) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1] ?? '')))].sort()
}

describe('message catalogs', () => {
    for (const [name, catalog] of Object.entries(catalogs)) {
        for (const locale of secondaryLocales) {
            it(`${name}: ${locale} covers every English key with the same placeholders and shape`, () => {
                const keys = Object.keys(catalog.en)
                expect(keys.length).toBeGreaterThan(0)
                expect(Object.keys(catalog[locale]).sort()).toEqual([...keys].sort())
                for (const key of keys) {
                    const english = catalog.en[key]
                    const localized = catalog[locale][key]
                    expect(english, key).toBeDefined()
                    expect(localized, key).toBeDefined()
                    if (english === undefined || localized === undefined) continue
                    expect(typeof localized, key).toBe(typeof english)
                    expect(placeholders(localized), key).toEqual(placeholders(english))
                    for (const text of texts(english)) expect(text.trim().length, key).toBeGreaterThan(0)
                    for (const text of texts(localized)) expect(text.trim().length, key).toBeGreaterThan(0)
                    if (typeof english !== 'string') expect(english.other, key).toBeDefined()
                }
            })
        }
    }

    it('common has a title and a generic message for every public error code', () => {
        for (const code of PUBLIC_ERROR_CODES) {
            expect(commonMessages.en[`error.${code}.title`]).toBeDefined()
            expect(commonMessages.en[`error.${code}.message`]).toBeDefined()
        }
    })

    it('surface catalogs never repeat Options-only copy that the bundle gate forbids in pages', () => {
        const forbidden = ['Follow the system setting', 'High contrast follows your system', '跟随系统设置', 'Also detect selections', '同时检测输入框', 'Translate as soon as text is selected', '选中文字后直接翻译', 'Pin new cards by default', '新卡片默认固定', 'Model capabilities', '模型能力', 'Model catalog', '模型目录', 'models.dev', 'Export backup', '导出备份', 'limid-backup', 'Vocabulary learning export', '生词学习导出']
        for (const catalog of [commonMessages, quickMessages, kernelMessages, workerMessages, contextualLookupMessages, cardSizingMessages, wordHoverMessages]) {
            const text = JSON.stringify(catalog)
            for (const marker of forbidden) expect(text).not.toContain(marker)
        }
    })

    it('keeps backup export reasons in Options while preserving the common import too-large message', () => {
        for (const reason of BACKUP_EXPORT_PROBLEMS) {
            const key = `backup.error.${reason}` as const
            const learningKey = `vocabularyExport.error.${reason}` as const
            for (const locale of LOCALES) {
                expect(optionsMessages[locale][key]).toBeDefined()
                expect(optionsMessages[locale][learningKey]).toBeDefined()
            }
            for (const catalog of [commonMessages, quickMessages, kernelMessages, workerMessages, sidepanelMessages]) expect(catalog.en).not.toHaveProperty(key)
        }
        expect(commonMessages.en['error.reason.backup-too-large']).toBeDefined()
    })
})
