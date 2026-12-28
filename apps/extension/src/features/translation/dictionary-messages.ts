import type { CatalogSet } from '../../i18n/translator'

const en = {
    word: 'Word: ', originalForm: 'Original form: ', meanings: 'Meanings', examples: 'Examples', etymology: 'Etymology',
    meaningInContext: 'Meaning in context', sentenceMeaning: 'Sentence meaning', idioms: 'Idioms and collocations',
}
const zh: Record<keyof typeof en, string> = {
    word: '词条：', originalForm: '原形：', meanings: '释义', examples: '例句', etymology: '词源',
    meaningInContext: '语境释义', sentenceMeaning: '句意', idioms: '习语与搭配',
}
export const dictionaryMessages: CatalogSet<typeof en> = { en, 'zh-CN': zh }
