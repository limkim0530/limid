/** Controlled provider content, not a promise that a real model always follows the display grammar. */
export const INLINE_SENTENCES = ['It was pure serendipity (on a rainy day).', 'We found serendipity again.', 'We found serendipity again.']

export function inlineDictionaryOutput(word = 'serendipity', contextual = false, translated = true): string {
    return [
        `Word: ${word}`, '', '[English] · /ˌsɛrənˈdɪpɪti/', '',
        ...(contextual ? ['Meaning in context:', 'A chance discovery in this particular sentence.', '', 'Sentence meaning:', 'The complete passage supplies the context.', '', 'Idioms and collocations:', 'An unexpected discovery; no additional idiom is assumed.', ''] : ['Original form: serendipity', '', 'Meanings:', '[noun] An unexpected, happy discovery. / 意外的美好发现。', '']),
        'Examples:', '',
        ...INLINE_SENTENCES.flatMap((sentence, index) => [`${index + 1}. ${sentence}`, '', ...(translated ? [`    Translation: ${index === 1 ? sentence : `意外的发现 ${index + 1}。`}`, ''] : [])]),
        ...(contextual ? [] : ['Etymology:', 'From an older name for an island.']),
    ].join('\n')
}

export const inlineGeneratedOutput = (terms: string[]) => 'Examples:\n\n' + terms.map((term, index) => `${index + 1}. Nous découvrons ${term} ensemble (chaque matin).`).join('\n\n')

/** Reproduces technical identifiers and minor LLM drift with partial tail degradation. */
export function resilientContextualOutput(word = 'single entry'): string {
    return [
        `Word: ${word}`,
        '',
        '[English] · /ˈsɪŋ.ɡəl ˈɛn.tri/',
        '',
        'Meaning in context:',
        '在本语境中，single entry 指的是压缩包文件中只包含一个条目（即一个单独的文件或目录）。',
        '',
        'Sentence meaning:',
        '每个压缩包都包含一个单一的条目，其平台已嵌入在名称中（例如 codex-x86_64-unknown-linux-musl），环境变量 $HOME 与泛型 Array<T> 详见 https://example.com/a_b。',
        'Examples:',
        '1. Extract the single entry from `codex-x86_64-unknown-linux-musl.tar.gz`.',
        '  Translation: 从 `codex-x86_64-unknown-linux-musl.tar.gz` 中提取单一条目。',
        '2. The archive holds a single entry at $HOME/bin.',
        '  Translation: 压缩包在 $HOME/bin 中只包含一个条目。',
        'Note: Additional model remark after examples.',
    ].join('\n')
}
