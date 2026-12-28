import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { lexMarkdown } from '../src/features/markdown/lex-markdown'

export default defineUnlistedScript(() => {
    // Keep the registered leaf independent of the loader, React and all request clients.
    ;(globalThis as Record<string, unknown>).__limidMarkdownLexer__ = { lex: lexMarkdown }
})
