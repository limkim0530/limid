import { expect, it } from 'vitest'
import { isMarkdownOutput } from './output-rendering'

it.each([
    ['inherit', false, false], ['inherit', true, true],
    ['text', false, false], ['text', true, false],
    ['markdown', false, true], ['markdown', true, true],
] as const)('renders %s with global %s as Markdown=%s', (format, global, expected) => {
    expect(isMarkdownOutput(format, global)).toBe(expected)
})
