import { describe, expect, it } from 'vitest'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { resultSpeechText } from './result-speech-text'
import type { TranslationViewState } from './use-translation'

const result = (text: string, targetLanguage = 'zh-Hans'): TranslationViewState => ({
    text, status: 'completed', outputRenderingFormat: 'text', input: { text: 'run', sourceLanguage: 'en', targetLanguage },
})
describe('complete dictionary reading projection', () => {
    it.each([false, true])('reads the word structure in the order on the screen and all original values without protocol labels, IPA or metadata (origin last in the text: %s)', originLast => {
        const raw = inlineDictionary({ originLast }), state = result(raw)
        expect(resultSpeechText(state)).toBe([
            'run', '原形：run', '释义', '[verb] Move quickly.', '词源', 'Old English.', '例句',
            'I run (with friends).', 'I run (with friends).', 'Run again.', 'Run again.', 'Run again.', 'Run again.',
        ].join('\n\n'))
        expect(state.text).toBe(raw)
        expect(resultSpeechText(state)).not.toMatch(/Word:|Original form:|Meanings:|Examples:|Translation:|Etymology:|\[English\]|rʌn/)
    })
    it('uses the resolved target for context sections ahead of an unrun request target', () => {
        const state = { ...result(inlineDictionary({ context: true }), 'ja'), language: { sourceLanguage: 'en', targetLanguage: 'zh-Hant', sourceKind: 'explicit' as const } }
        expect(resultSpeechText(state)).toBe([
            'run', '語境釋義', 'Move quickly.', '句意', 'The runner moves.', '習語與搭配', 'None apply.', '例句',
            'I run (with friends).', 'I run (with friends).', 'Run again.', 'Run again.', 'Run again.', 'Run again.',
        ].join('\n\n'))
    })
    it.each([['en', 'Meaning in context'], ['ja', '文脈での意味'], ['fr-CA', 'Sens en contexte'], ['unknown', 'Meaning in context']])('reads target %s content headings without changing body text', (target, heading) => {
        const text = resultSpeechText(result(inlineDictionary({ context: true, translations: false }), target))
        expect(text).toContain(heading + '\n\nMove quickly.')
        expect(text).toContain('I run (with friends).\n\nRun again.\n\nRun again.')
        expect(text).not.toContain('    Translation:')
    })
    it.each(['connecting', 'streaming', 'failed', 'cancelled'] as const)('keeps %s partial output raw even when it looks like a dictionary', status => {
        const state = { ...result(inlineDictionary()), status }
        expect(resultSpeechText(state)).toBe(state.text)
    })
    it.each(['Just say Meanings: without a dictionary.', 'Word: run\n\nMeanings:', inlineExamples])('keeps unrecognized or non-dictionary output raw', raw => {
        expect(resultSpeechText(result(raw))).toBe(raw)
    })
    it('includes degraded tail and technical characters in completed dictionary speech text without protocol labels', () => {
        const raw = [
            'Word：single entry',
            '[English] · /ˈsɪŋ.ɡəl ˈɛn.tri/',
            'Meaning in context:',
            'A single entry.',
            'Sentence meaning:',
            'Contains codex-x86_64-unknown-linux-musl.',
            'Examples:',
            '1. Run `codex-x86_64-unknown-linux-musl`.',
            'Note: Extra closing remark.',
        ].join('\n')
        expect(resultSpeechText(result(raw, 'zh-Hans'))).toBe([
            'single entry',
            '语境释义',
            'A single entry.',
            '句意',
            'Contains codex-x86_64-unknown-linux-musl.',
            '例句',
            'Run `codex-x86_64-unknown-linux-musl`.',
            'Note: Extra closing remark.',
        ].join('\n\n'))
    })
    it('keeps a truncated dictionary raw', () => {
        const state = { ...result(inlineDictionary()), truncated: true }
        expect(resultSpeechText(state)).toBe(state.text)
    })
})
