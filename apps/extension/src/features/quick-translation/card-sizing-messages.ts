import type { Locale } from './card-sizing-ui-api'

const en = {
    size: 'Resize card', help: 'Arrow keys resize; Shift uses a larger step; Home restores the default size.',
    width: 'Width', height: 'Height', decreaseWidth: 'Decrease width', increaseWidth: 'Increase width', decreaseHeight: 'Decrease height', increaseHeight: 'Increase height', reset: 'Restore default size',
}
const zh: typeof en = {
    size: '调整卡片大小', help: '方向键调整大小；Shift 使用较大步长；Home 恢复默认大小。',
    width: '宽度', height: '高度', decreaseWidth: '减小宽度', increaseWidth: '增大宽度', decreaseHeight: '减小高度', increaseHeight: '增大高度', reset: '恢复默认大小',
}
export const cardSizingMessages: Readonly<Record<Locale, Readonly<Record<keyof typeof en, string>>>> = { en, 'zh-CN': zh }

export const cardSizingText = (locale: Locale) => cardSizingMessages[locale]
