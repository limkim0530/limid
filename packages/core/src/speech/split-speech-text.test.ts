import { describe, expect, it } from 'vitest'
import { splitSpeechText, stripMarkdownForSpeech } from './split-speech-text'

describe('stripMarkdownForSpeech', () => {
    it('removes code blocks, links, headings, list markers, emphasis, URLs, tags and emoji', () => {
        const input =
            '# Title\n\nSome **bold** and _italic_ text with `code` and a [link](https://example.com).\n\n```js\nconsole.log(1)\n```\n- item one\n1. item two\n> quoted\nVisit https://example.org now 🚀 <b>tag</b>'
        const clean = stripMarkdownForSpeech(input)
        expect(clean).not.toMatch(/[#*_`[\]<>]/)
        expect(clean).not.toContain('console.log')
        expect(clean).not.toContain('https://')
        expect(clean).not.toContain('🚀')
        expect(clean).toContain('Title')
        expect(clean).toContain('Some bold and italic text with code and a link.')
        expect(clean).toContain('item one')
        expect(clean).toContain('item two')
        expect(clean).toContain('quoted')
        expect(clean).toContain('tag')
    })

    it('returns an empty string for blank or markup-only input', () => {
        expect(stripMarkdownForSpeech('   \n\n')).toBe('')
        expect(stripMarkdownForSpeech('```\ncode only\n```')).toBe('')
        expect(stripMarkdownForSpeech('---\n| --- | :-: |\n***')).toBe('')
    })

    it('keeps asterisks and underscores that belong to the text', () => {
        expect(stripMarkdownForSpeech('**2024** was *2*3* or a * b, not `snake_case` or __bold__')).toBe('2024 was 2*3 or a * b, not snake_case or bold')
    })

    it('stops an address at the text that follows it', () => {
        expect(stripMarkdownForSpeech('见 https://example.com/a?b=1。后面继续')).toBe('见 。后面继续')
        expect(stripMarkdownForSpeech('<https://example.com> 1 < 2 and 3 > 2')).toBe('1 < 2 and 3 > 2')
    })

    it('removes whole emoji but keeps the joiners a script needs', () => {
        const joiner = String.fromCharCode(0x200d)
        expect(stripMarkdownForSpeech(`Hi 👩🏽${joiner}💻 🇫🇷 there, 20°C → 1️⃣`)).toBe('Hi there, 20°C 1')
        const word = `क्${joiner}ष`
        expect(stripMarkdownForSpeech(word)).toBe(word)
    })

    it('skips quoted code blocks and reads on after a fence that is never closed', () => {
        expect(stripMarkdownForSpeech('> ```js\n> hidden()\n> ```\n> shown')).toBe('shown')
        expect(stripMarkdownForSpeech('```js\nstill read')).toBe('still read')
        expect(stripMarkdownForSpeech('```inline``` then text\nnext')).toBe('inline then text\nnext')
    })
})

describe('splitSpeechText', () => {
    it('returns no chunks for empty or markup-only input', () => {
        expect(splitSpeechText('')).toEqual([])
        expect(splitSpeechText('```\nx\n```')).toEqual([])
    })

    it('packs short sentences into one chunk', () => {
        expect(splitSpeechText('Hello there. How are you? Fine.')).toEqual(['Hello there. How are you? Fine.'])
    })

    it('ends a piece after a sentence in several scripts, with its closing quote', () => {
        expect(splitSpeechText('Version 2.0 shipped! Really? Yes.', { maxChunkLength: 22 })).toEqual(['Version 2.0 shipped!', 'Really? Yes.'])
        expect(splitSpeechText('他说：“你好。”再见！', { maxHanChunkLength: 9 })).toEqual(['他说：“你好。”', '再见！'])
    })

    it('leaves decimals and addresses whole', () => {
        expect(splitSpeechText('Pi is about 3.14159 and more', { maxChunkLength: 16 })).toEqual(['Pi is about', '3.14159 and more'])
        expect(splitSpeechText('Please visit example.com today', { maxChunkLength: 23 })).toEqual(['Please visit', 'example.com today'])
    })

    it('ends a piece at a line break or semicolon before anything weaker', () => {
        expect(splitSpeechText('first line\nsecond, longer line', { maxChunkLength: 20 })).toEqual(['first line', 'second, longer line'])
        expect(splitSpeechText('one two; three, four', { maxChunkLength: 16 })).toEqual(['one two;', 'three, four'])
    })

    it('cuts text without any pause at the limit and never inside a character', () => {
        expect(splitSpeechText('𠮷'.repeat(5), { maxHanChunkLength: 2 })).toEqual(['𠮷𠮷', '𠮷𠮷', '𠮷'])
        expect(splitSpeechText('x'.repeat(7), { maxChunkLength: 3 })).toEqual(['xxx', 'xxx', 'x'])
    })

    it('keeps every chunk within the limit and preserves the words in order', () => {
        const words = Array.from({ length: 120 }, (_, index) => `word${index}`)
        const text = `${words.join(' ')}.`
        const chunks = splitSpeechText(text, { maxChunkLength: 60 })
        expect(chunks.length).toBeGreaterThan(1)
        for (const chunk of chunks) {
            expect(Array.from(chunk).length).toBeLessThanOrEqual(60)
        }
        expect(chunks.join(' ').split(/\s+/)).toEqual(text.split(/\s+/))
    })

    it('uses the shorter limit for Han text and prefers breaking at clause punctuation', () => {
        const sentence = `${'这是一个很长的句子，'.repeat(12)}结束。`
        const chunks = splitSpeechText(sentence, { maxHanChunkLength: 50 })
        expect(chunks.length).toBeGreaterThanOrEqual(3)
        for (const chunk of chunks) {
            expect(Array.from(chunk).length).toBeLessThanOrEqual(50)
        }
        for (const chunk of chunks.slice(0, -1)) {
            expect(chunk.endsWith('，')).toBe(true)
        }
        expect(chunks.join('')).toBe(sentence)
    })

    it('does not merge Latin and Han pieces beyond the Han limit', () => {
        const latin = `${'a'.repeat(90)}.`
        const han = `${'汉'.repeat(20)}。`
        expect(splitSpeechText(`${latin} ${han}`, { maxChunkLength: 200, maxHanChunkLength: 100 })).toEqual([latin, han])
    })
})
