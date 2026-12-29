import { dictionaryContentTitles } from './dictionary-content-titles'
import { dictionaryView } from './dictionary-view'
import type { TranslationViewState } from './use-translation'

/** Reading projection only. Every stored value, copied result and speech anchor stays raw. */
export function resultSpeechText(result: TranslationViewState): string {
    if (result.status !== 'completed' || result.truncated) return result.text
    const view = dictionaryView(result.text, true)
    if (!view?.headword) return result.text
    const titles = dictionaryContentTitles(result.language?.targetLanguage ?? result.input?.targetLanguage)
    return [
        view.headword.text,
        ...(view.originalForm ? [titles.originalForm + view.originalForm.text] : []),
        ...view.sections.flatMap(section => section.text ? [titles[section.kind], section.text.text] : []),
        ...(view.etymology ? [titles.etymology, view.etymology.text] : []),
        ...(view.examples.length ? [titles.examples, ...view.examples.flatMap(example => [example.sentence.text, ...(example.translation ? [example.translation.text] : [])])] : []),
        ...(view.tail ? [view.tail.text] : []),
    ].join('\n\n')
}
