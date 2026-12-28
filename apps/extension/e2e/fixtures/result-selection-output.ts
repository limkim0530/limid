export const RESULT_SELECTION_SENTENCE = 'A careful reader can translate this complete sentence across bold and italic text, then return to the original result without losing the surrounding task or the unrun draft.'
export const RESULT_SELECTION_CHINESE = '这段中文译文可以再次翻译并返回原结果，原来的任务和没有提交的草稿都会保留。'
export const RESULT_SELECTION_MARKDOWN = '# Selected result\n\nA **careful reader** can translate this complete sentence across bold and *italic text*, then return to the original result without losing the surrounding task or the unrun draft.\n\nAnother phrase to translate.\n\nFailure phrase\n\n[Visible link](https://example.com/private-target)\n\n| left | right |\n| --- | --- |\n| below | last |\n\n```js\nconst value = 1;\n```\n\nMathematics: $x^2+1$.'

/** Exact controlled provider output. Requests and navigation still use the real extension. */
export function resultSelectionOutput(input: string): string {
    if (input === 'Preview source') return 'Original 2D gpy hand-drawn physics workshop, supporting stroke geometry analysis.'
    if (input === 'Long source') return Array.from({ length: 25 }, (_, i) => `Passage ${i} 🌐 ${RESULT_SELECTION_SENTENCE}`).join('\n\n')
    if (input === 'Markdown source') return RESULT_SELECTION_MARKDOWN
    if (input === 'Plain source') return RESULT_SELECTION_SENTENCE + '\n\nAnother plain phrase.'
    if (input === 'Chinese source') return RESULT_SELECTION_CHINESE
    if (input === 'Oversize source') return 'a'.repeat(20_001) + '\n\nEnd.'
    return /[\u3400-\u9fff]/u.test(input) ? 'The selected Chinese text was translated back into English.' : '选中的译文已经再次翻译。'
}
