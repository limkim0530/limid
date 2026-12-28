import type { CatalogSet, Messages } from '../translator'

/** The Service Worker's only copy: the context menu titles. */
const en = {
    'menu.translate': 'Translate with Limid',
    'menu.captureRegion': 'Recognize text in area',
    'menu.captureImage': 'Recognize text in image',
    'menu.pause': 'Pause selection translation',
    'menu.resume': 'Resume selection translation',
} as const

const zhCN: Messages<typeof en> = {
    'menu.translate': '用 Limid 翻译',
    'menu.captureRegion': '识别区域文字',
    'menu.captureImage': '识别图片文字',
    'menu.pause': '暂停划词翻译',
    'menu.resume': '开启划词翻译',
}

export const workerMessages: CatalogSet<typeof en> = { en, 'zh-CN': zhCN }
