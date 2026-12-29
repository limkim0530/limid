/** `originLast` is the order that entries had in 0.1.0; saved results still have it. */
export function inlineDictionary({ word = 'run', ipa = 'rʌn', sentences = ['I run (with friends).', 'Run again.', 'Run again.'], translations = true, context = false, originLast = false } = {}): string {
    return [
        `Word: ${word}`, '', ...(ipa ? [`[English] · /${ipa}/`, ''] : []),
        ...(context ? ['Meaning in context:', 'Move quickly.', '', 'Sentence meaning:', 'The runner moves.', '', 'Idioms and collocations:', 'None apply.', ''] : ['Original form: run', '', 'Meanings:', '[verb] Move quickly.', '']),
        ...(context || originLast ? [] : ['Etymology:', 'Old English.', '']),
        'Examples:', '',
        ...sentences.flatMap((sentence, index) => [`${index + 1}. ${sentence}`, '', ...(translations ? [`    Translation: ${sentence}`, ''] : [])]),
        ...(!context && originLast ? ['Etymology:', 'Old English.'] : []),
    ].join('\n')
}

export const inlineExamples = 'Examples:\n\n1. Bonjour (mon ami).\n\n2. Encore une phrase.'
