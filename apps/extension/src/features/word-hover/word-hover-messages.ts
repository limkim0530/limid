import type { Locale } from './word-hover-api'

const en = {
    ai: 'AI preview', details: 'Open full definition',
    pronounce: 'Pronounce', stop: 'Stop', save: 'Save word', saving: 'Saving…', remove: 'Remove word', removing: 'Removing…', close: 'Close',
    checkFailed: 'Could not check this word. Click the star to retry.', removeFailed: 'Could not remove this word. Try again.',
    loading: 'Loading…', retry: 'Retry',
    saveFailed: 'Could not save this word. Try again.', speechFailed: 'Could not pronounce this word. Try again.',
    unavailable: 'Preview unavailable. Retry or open the full definition.',
    disabled: 'Enable word previews in settings.',
    settings: 'Settings changed. Close this preview and try again.',
    busy: 'Word previews are busy. Retry or open the full definition.',
    timeout: 'The preview took too long. Retry or open the full definition.',
    config: 'This provider or model is unavailable. Check settings.',
    noun: 'noun', verb: 'verb', adjective: 'adjective', adverb: 'adverb', pronoun: 'pronoun',
    preposition: 'preposition', conjunction: 'conjunction', interjection: 'interjection', article: 'article', other: 'other',
}

const zh: Readonly<Record<keyof typeof en, string>> = {
    ai: 'AI 简明释义', details: '查看完整释义',
    pronounce: '发音', stop: '停止', save: '收藏', saving: '收藏中…', remove: '取消收藏', removing: '正在取消收藏…', close: '关闭',
    checkFailed: '未能读取收藏状态，点击星标重试。', removeFailed: '未能取消收藏，请重试。',
    loading: '加载中…', retry: '重试',
    saveFailed: '未能收藏该词，请重试。', speechFailed: '未能朗读该词，请重试。',
    unavailable: '暂未取得简明释义，可重试或查看完整释义。',
    disabled: '请在设置中开启悬停查词。',
    settings: '设置已更改，请关闭此卡后重试。',
    busy: '简明释义请求繁忙，可重试或查看完整释义。',
    timeout: '简明释义请求超时，可重试或查看完整释义。',
    config: '此服务或模型不可用，请检查设置。',
    noun: '名词', verb: '动词', adjective: '形容词', adverb: '副词', pronoun: '代词',
    preposition: '介词', conjunction: '连词', interjection: '感叹词', article: '冠词', other: '其它',
}

export const wordHoverMessages: Readonly<Record<Locale, Readonly<Record<keyof typeof en, string>>>> = { en, 'zh-CN': zh }
