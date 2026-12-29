import type { Locale } from './contextual-lookup-ui-api'

const en = {
    selectionAction: 'Translate selection', selectionCancel: 'Cancel selection',
    selectionLimit: 'Select up to 20,000 characters (40,000 UTF-16 units).', selectionMath: 'This mathematical selection cannot be read reliably. Select plain text or copy the result.',
    selectionUnavailable: 'This selection cannot be read reliably. Select a smaller part of the result.',
    source: 'Original text (read only)', hint: 'Select a word to translate or look up',
    cancel: 'Cancel selection', current: 'Lookup: ',
    action: 'Look up', actionHint: 'Look up in the context of the sentence', translate: 'Translate', translateLabel: 'Translate selected text',
    listen: 'Read selected word', stopReading: 'Stop reading selected word', waiting: 'Preparing lookup…',
    pageTitle: 'Look up with page context', pagePassage: 'Same passage', pageControl: 'This text field',
    pageSend: 'Send context lookup', pageCancel: 'Return to task', pageReady: 'Only the passage below will be sent. Your selection is highlighted.',
    pageChanged: 'The page or current task changed. View the context again.',
    pageUnavailable: 'Page context is unavailable. Reselect the text, or select the full sentence and look up a word in the original.',
    pageLarge: 'This context exceeds the reading limit. select the full sentence and look up a word in the original.',
}
const zh: Record<keyof typeof en, string> = {
    selectionAction: '翻译选中内容', selectionCancel: '取消选择',
    selectionLimit: '最多选择 20,000 个字符（40,000 个 UTF-16 单元）。', selectionMath: '无法可靠读取这段数学选区。请选择普通文字或复制结果。',
    selectionUnavailable: '无法可靠读取这段选区。请缩小选择范围。',
    source: '原文（只读）', hint: '选词后可翻译或查词',
    cancel: '取消选词', current: '查词：', action: '查词', actionHint: '结合句子语境查词', translate: '翻译', translateLabel: '翻译选词',
    listen: '朗读选词', stopReading: '停止朗读选词',
    waiting: '准备查询选词…',
    pageTitle: '网页语境查词', pagePassage: '同一段文字', pageControl: '本输入框',
    pageSend: '发送语境并查词', pageCancel: '返回原任务', pageReady: '将发送以下段落，标记处为网页选区。',
    pageChanged: '网页或当前任务已改变，请重新查看语境。',
    pageUnavailable: '无法取得可靠的网页语境。请重新选择，或选中完整句子后使用原文查词。',
    pageLarge: '这段语境超过读取上限。请选择所需完整句子后使用原文查词。',
}
export const contextualLookupMessages: Readonly<Record<Locale, Readonly<Record<keyof typeof en, string>>>> = { en, 'zh-CN': zh }

export function contextualLookupText(locale: Locale, key: keyof typeof en): string { return contextualLookupMessages[locale][key] }
