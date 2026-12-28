import { MAX_VOCABULARY_MATCH_TEXT_LENGTH, MAX_VOCABULARY_MATCH_TEXTS, vocabularyRequestSchema, type VocabularyRequest } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createMatchClient, MAX_MATCH_CHARACTERS, MAX_MATCH_TEXTS, type MatchText } from './match-client'
import { MAX_RUN_LENGTH } from './page-text'

const text = (value: string, language = 'en'): MatchText => ({ text: value, language })
const reply = (matches: unknown) => ({ version: 1, type: 'vocabulary.matched', payload: { matches } })
const textsOf = (message: VocabularyRequest): MatchText[] => {
    if (message.type !== 'vocabulary.match') throw new Error('unexpected request')
    return message.payload.texts
}

describe('createMatchClient', () => {
    it('mirrors the limits of the contract', () => {
        expect(MAX_MATCH_TEXTS).toBe(MAX_VOCABULARY_MATCH_TEXTS)
        expect(MAX_RUN_LENGTH).toBe(MAX_VOCABULARY_MATCH_TEXT_LENGTH)
    })
    it('sends valid requests, splits long lists and keeps the order', async () => {
        const send = vi.fn((message: VocabularyRequest) => {
            expect(vocabularyRequestSchema.safeParse(message).success).toBe(true)
            return Promise.resolve(reply(textsOf(message).map(({ text: value }) => value.startsWith('mark') ? [0, 4] : [])))
        })
        const match = createMatchClient(send)
        expect(await match([])).toEqual([])
        expect(send).not.toHaveBeenCalled()
        const many = Array.from({ length: MAX_MATCH_TEXTS + 1 }, (_, index) => text(index === MAX_MATCH_TEXTS ? 'mark' : 'word'))
        const matches = await match(many)
        expect(matches).toHaveLength(many.length)
        expect(matches.at(-1)).toEqual([0, 4])
        expect(send.mock.calls.map(([message]) => textsOf(message).length)).toEqual([MAX_MATCH_TEXTS, 1])

        send.mockClear()
        await match(Array.from({ length: 21 }, () => text('x'.repeat(MAX_RUN_LENGTH))))
        expect(send.mock.calls.map(([message]) => textsOf(message).length)).toEqual([MAX_MATCH_CHARACTERS / MAX_RUN_LENGTH, 1])
    })
    it('replaces an impossible page language and leaves the rest to the worker', async () => {
        const send = vi.fn((_message: VocabularyRequest) => Promise.resolve(reply([[], []])))
        await createMatchClient(send)([text('a', 'x'.repeat(36)), text('b', 'xx-page')])
        expect(textsOf(send.mock.calls[0]![0]).map(({ language }) => language)).toEqual(['auto', 'xx-page'])
    })
    it.each([
        undefined, null, 'ok', { version: 1, type: 'error', payload: { error: {} } }, { version: 2, type: 'vocabulary.matched', payload: { matches: [[]] } },
        reply(undefined), reply([]), reply([[], []]), reply([[0]]), reply([[0, 0]]), reply([[2, 1]]), reply([[0, 6]]), reply([[-1, 2]]), reply([[0, 1.5]]), reply([['0', 1]]), reply([[0, 2, 1, 3]]), reply([{}]),
    ])('rejects a malformed reply %#', async (raw) => {
        await expect(createMatchClient(() => Promise.resolve(raw))([text('words')])).rejects.toThrow('unavailable')
    })
    it('passes a failed request on', async () => {
        await expect(createMatchClient(() => Promise.reject(new Error('gone')))([text('words')])).rejects.toThrow('gone')
    })
})
