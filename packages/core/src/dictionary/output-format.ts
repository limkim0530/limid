/** Human-readable display grammar for future dictionary requests; only prompt builders import this module. */
export function dictionaryOutputFormat(target: string, sameLanguage: boolean, contextual = false, automaticSource = false): string[] {
    return [
        'Use the exact English labels below, ordinary text and blank lines, replacing placeholders with actual content. Word contains only the explicit headword (the most likely correct spelling); explain any correction in the meaning section. Original form is optional.',
        'The phonetic paragraph must be the next nonempty paragraph after Word. Omit that entire paragraph if no meaningful transcription is available; never return empty slashes or a placeholder.',
        'Number single-line original sentences consecutively from 1, at most 10. Separate paragraphs with blank lines. Keep parentheses that belong to the original sentence.',
        sameLanguage ? 'Omit every Translation paragraph for this same-language dictionary.' : automaticSource
            ? `Identify the original language and writing form. If both match ${target}, omit all Translation paragraphs; otherwise translate every example into ${target}. Use four ASCII spaces, then Translation: , in a separate paragraph. Include translations for all examples or none. Never repeat an identical sentence or append translations in parentheses.`
            : `For every example, put its translation in ${target} in a separate paragraph, indented with exactly four ASCII spaces and prefixed Translation: . Never put the translation in sentence-final parentheses.`,
        'Structure, headword, phonetics, sentences and translations must be plain text: no Markdown emphasis, escapes, code, links, images, HTML, entities or math. Section bodies must not contain fences, indented code, quotes, tables, headings, other lists or link definitions. Keep the headword within 100 characters, phonetics within 120 and each sentence or translation within 500.',
        'Reply in the following format and nothing else:',
        '',
        'Word: <word>',
        '',
        '[<language>] · /<phonetic notation>/',
        '',
        ...(contextual ? [
            'Meaning in context:', `<meaning in this context, in ${target}>`, '',
            'Sentence meaning:', `<meaning of the containing sentence, in ${target}>`, '',
            'Idioms and collocations:', `<idiom or collocation explained in ${target}, or an explicit statement of uncertainty or non-applicability in ${target}>`, '',
        ] : ['Original form: <original form, if any>', '', 'Meanings:', sameLanguage ? '[<part of speech>] <meaning>' : `[<part of speech>] <meaning in ${target}> / <meaning in the original language>`, '']),
        'Examples:', '', '1. <sentence>', '',
        ...(sameLanguage ? [] : [`    Translation: <sentence translation in ${target}>`, '']),
        '2. <sentence>', '',
        ...(sameLanguage ? [] : [`    Translation: <sentence translation in ${target}>`, '']),
        '3. <sentence>',
        ...(sameLanguage ? [] : ['', `    Translation: <sentence translation in ${target}>`]),
        ...(contextual ? [] : ['', 'Etymology:', `<etymology in ${target}>`]),
    ]
}
