import { describe, expect, it } from 'vitest'
import { languageMatchesScript, termSourceLanguage } from './language-script'
import { assumePreferredSource, detectedLanguageCode, resolveTranslationLanguage } from './translation-language'

const pair = { first: 'zh-Hans', second: 'en' }
const input = (text: string) => ({ text, sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: pair })
const detection = (language: string, isReliable = true, percentage = 100) => ({ result: { isReliable, languages: [{ language, percentage }] } })

describe('language direction', () => {
    it.each([['设备', 'ga', 'en', 'zh-Hans'], ['device', 'sr', 'zh-Hans', 'en'], ['bank', 'ceb', 'zh-Hans', 'en']])(
        'does not treat the native unreliable %s result as reliable', (text, native, targetLanguage, sourceLanguage) => {
            expect(resolveTranslationLanguage(input(text), true, detection(native, false))).toEqual({ targetLanguage, sourceLanguage, sourceKind: 'assumed' })
        },
    )
    it.each(['en', 'zh-Hans'])('keeps fixed %s even when the original is already in it', targetLanguage => {
        expect(resolveTranslationLanguage({ ...input('device'), targetLanguage, autoTargets: undefined }, true, detection('fr')))
            .toEqual({ targetLanguage, sourceKind: 'unknown' })
    })
    it.each([['zh-Hant', 'en'], ['en-US', 'zh-Hans'], ['fr', 'zh-Hans']])('uses explicit source %s without detection', (sourceLanguage, targetLanguage) => {
        expect(resolveTranslationLanguage({ ...input('irrelevant'), sourceLanguage }, true, detection('ja')))
            .toEqual({ targetLanguage, sourceLanguage, sourceKind: 'explicit' })
    })
    it('keeps a reliably detected third language and does not invent Chinese writing form', () => {
        expect(resolveTranslationLanguage(input('Bonjour à toutes et à tous.'), true, detection('FR-fr', true, 80)))
            .toEqual({ targetLanguage: 'zh-Hans', sourceLanguage: 'fr', sourceKind: 'detected' })
        expect(resolveTranslationLanguage(input('速度取决于设备及浏览器'), true, detection('zh')))
            .toEqual({ targetLanguage: 'en', sourceLanguage: 'zh', sourceKind: 'detected' })
    })
    it.each(['und', 'unknown', 'zz'])('rejects unmappable native %s and script contradictions', language => {
        expect(resolveTranslationLanguage(input('设备'), true, detection(language)).sourceKind).toBe('assumed')
        expect(resolveTranslationLanguage(input('设备'), true, detection('en')).sourceLanguage).toBe('zh-Hans')
        expect(resolveTranslationLanguage(input('device'), true, detection('zh')).sourceLanguage).toBe('en')
    })
    it('requires 80% reliable evidence and uses the first candidate only', () => {
        expect(resolveTranslationLanguage(input('bonjour'), true, detection('fr', true, 79.999)).sourceKind).toBe('assumed')
        expect(resolveTranslationLanguage(input('bonjour'), true, { result: { isReliable: true, languages: [{ language: 'und', percentage: 100 }, { language: 'fr', percentage: 100 }] } }).sourceKind).toBe('assumed')
    })
    // The user's own example first, then everyday technical texts.
    it.each([
        '利用 E4B Thinking 心理推导驱动 NPC', '用 React 写一个组件', '这个 API 返回 JSON', '在 GitHub 上提交 Pull Request', '把 Docker Compose file 部署到 AWS ECS',
        '使用 Claude Code 开发', 'Visual Studio Code 插件', 'VS Code Remote SSH 连接失败', 'Spring Boot Actuator 配置', '执行 git push origin main 失败', '关于 The Great Gatsby 的读后感',
        'JS 中 this 的指向', '变量 i 和 j 的值', 'IT 和 HR 部门', 'α 系数取 0.5', 'T恤', '卡拉OK', '买 iPhone', '12 设备？！', '汉abc字',
    ])('reads %s as Chinese with English terms', text => {
        expect(resolveTranslationLanguage(input(text), true)).toEqual({ targetLanguage: 'en', sourceLanguage: 'zh-Hans', sourceKind: 'assumed' })
        expect(assumePreferredSource(text, { first: 'en', second: 'zh-Hant' })).toBe('zh-Hant')
    })
    it.each([
        'The word 你好 means hello', 'What does 画蛇添足 mean?', 'How do you say 你好 in English?', 'Is 微信 popular in Europe?', 'My name is 王小明', 'She ordered 麻婆豆腐 and rice',
        'Huawei (华为) announced new products today', "Xi'an (西安) is a city", 'The Chinese term 人工智能 refers to artificial intelligence and is widely used in 中国.', '12 device？！',
    ])('reads %s as English with Chinese terms', text => {
        expect(resolveTranslationLanguage(input(text), true)).toEqual({ targetLanguage: 'zh-Hans', sourceLanguage: 'en', sourceKind: 'assumed' })
    })
    it.each(['123？！', '設備かな', '設備한', 'Next.js と TypeScript のセットアップ', 'React 컴포넌트를 만든다', 'Установите Docker Desktop и WSL', 'Привет'])(
        'makes no assumption about %s', text => expect(assumePreferredSource(text, pair)).toBeUndefined())
    it('accepts reliable evidence for a text with foreign terms, and still rejects a contradiction', () => {
        const other = { ...input('Next.js と TypeScript のセットアップ'), autoTargets: { first: 'ja', second: 'en' } }
        expect(resolveTranslationLanguage(other, true, detection('ja'))).toEqual({ targetLanguage: 'en', sourceLanguage: 'ja', sourceKind: 'detected' })
        expect(resolveTranslationLanguage(input('利用 E4B Thinking 心理推导驱动 NPC'), true, detection('zh'))).toMatchObject({ targetLanguage: 'en', sourceKind: 'detected' })
        expect(resolveTranslationLanguage(input('利用 E4B Thinking 心理推导驱动 NPC'), true, detection('en'))).toMatchObject({ targetLanguage: 'en', sourceKind: 'assumed' })
    })
    it.each([
        ['iPhone手机壳', 'zh-Hans', true], ['iPhone手机壳', 'en', false], ['T恤', 'zh', true], ['T恤', 'en', false], ['コンピューター', 'ja', true], ['コンピューター', 'zh', false],
        ["don't", 'en', true], ['Next.js 가이드', 'ko', true], ['ใช้ React', 'th', true], ['Docker 和 WSL', 'en', true], ['123', 'ru', true], ['Привет React', 'ru', false], ['Привет, мир React', 'ru', true],
    ] as const)('checks the script of %s against %s', (text, language, matches) => expect(languageMatchesScript(text, language)).toBe(matches))
    it('documents the pure-Han Japanese and Latin short-word ambiguity as assumptions', () => {
        expect(resolveTranslationLanguage(input('銀行'), true).sourceKind).toBe('assumed')
        expect(resolveTranslationLanguage({ ...input('bonjour'), autoTargets: { first: 'en', second: 'zh-Hans' } }, true))
            .toEqual({ targetLanguage: 'zh-Hans', sourceLanguage: 'en', sourceKind: 'assumed' })
    })
    it.each(['123', 'かな', '한글'])('falls back once for ambiguous %s with its task reason', text => {
        expect(resolveTranslationLanguage(input(text), true)).toEqual({ targetLanguage: pair.first, sourceKind: 'unknown', reason: 'ambiguous' })
    })
    it('does not apply the Chinese/English assumption to other pairs', () => {
        expect(resolveTranslationLanguage({ ...input('device'), autoTargets: { first: 'fr', second: 'de' } }, true))
            .toEqual({ targetLanguage: 'fr', sourceKind: 'unknown', reason: 'ambiguous' })
    })
    it('preserves the failure status, including a usable preference assumption', () => {
        expect(resolveTranslationLanguage(input('device'), true, { reason: 'detection-failed' })).toEqual({ targetLanguage: 'zh-Hans', sourceLanguage: 'en', sourceKind: 'assumed', reason: 'detection-failed' })
        expect(resolveTranslationLanguage(input('123'), true, { reason: 'detection-failed' })).toEqual({ targetLanguage: 'zh-Hans', sourceKind: 'unknown', reason: 'detection-failed' })
    })
    it('uses the whole existing context, not the selected English term, for direction', () => {
        expect(resolveTranslationLanguage(input('在这个完整的中文句子里，这台设备使用 device 这个名称。'), true)).toMatchObject({ targetLanguage: 'en', sourceLanguage: 'zh-Hans' })
    })
    it('lets a word contradict its result source hint and reliable evidence win over a hint', () => {
        expect(resolveTranslationLanguage({ ...input('device'), lookupSourceLanguage: 'zh-Hans' }, true)).toMatchObject({ targetLanguage: 'zh-Hans', sourceLanguage: 'en' })
        expect(resolveTranslationLanguage({ ...input('设备'), lookupSourceLanguage: 'en' }, true)).toMatchObject({ targetLanguage: 'en', sourceLanguage: 'zh-Hans' })
        expect(resolveTranslationLanguage({ ...input('bonjour'), lookupSourceLanguage: 'fr' }, true, detection('en'))).toMatchObject({ sourceLanguage: 'en', sourceKind: 'detected' })
    })
    it.each([['auto', { first: 'zh-Hans', second: 'de' }, 'zh-Hans'], ['en', undefined, 'en']])('reads a result word in the result language for target %s without calling it a pair guess', (targetLanguage, autoTargets, target) => {
        const word = { text: 'Gift', sourceLanguage: 'auto', targetLanguage, autoTargets }
        expect(resolveTranslationLanguage({ ...word, lookupSourceLanguage: 'de' }, true)).toEqual({ targetLanguage: target, sourceLanguage: 'de', sourceKind: 'context' })
        expect(resolveTranslationLanguage({ ...word, sourceLanguage: 'en', lookupSourceLanguage: 'de' }, true)).toMatchObject({ sourceLanguage: 'en', sourceKind: 'explicit' })
        expect(resolveTranslationLanguage({ ...word, text: '设备', lookupSourceLanguage: 'de' }, true).sourceKind).toBe('unknown')
    })
    it('keeps the text language for a chosen term unless its script differs', () => {
        expect(termSourceLanguage('设备', 'zh-Hans')).toBe('zh-Hans')
        expect(termSourceLanguage('device', 'zh-Hans')).toBe('auto')
        expect(termSourceLanguage('Gift', 'de')).toBe('de')
        expect(termSourceLanguage('device', 'auto')).toBe('auto')
    })
    it('uses the first language for other actions without applying detection', () => {
        expect(resolveTranslationLanguage(input('设备'), false, detection('zh'))).toEqual({ targetLanguage: 'zh-Hans', sourceKind: 'unknown' })
        expect(resolveTranslationLanguage({ ...input('设备'), sourceLanguage: 'zh-Hans', autoTargets: { first: 'zh-Hans', second: 'ja' } }, true).targetLanguage).toBe('ja')
    })
    it.each([['EN-us', 'en-US'], ['iw', 'he'], ['fil', 'tl'], ['nb', 'no'], ['ZH', 'zh'], ['und', undefined]])('maps %s to a known code', (code, expected) => {
        expect(detectedLanguageCode(code)).toBe(expected)
    })
})
