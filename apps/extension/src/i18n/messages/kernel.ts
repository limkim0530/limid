import type { CatalogSet, Messages } from '../translator'

/** The Content Kernel's only copy: the selection trigger button. */
const en = {
    trigger: 'Translate selection',
} as const

const zhCN: Messages<typeof en> = {
    trigger: '翻译选中文本',
}

export const kernelMessages: CatalogSet<typeof en> = { en, 'zh-CN': zhCN }
