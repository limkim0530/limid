import type { ReactNode } from 'react'
import { InlineSpeechButton } from './InlineSpeechButton'
import type { InlineSpeechControls } from './inline-speech-controls'
import { dictionaryContentTitles } from './dictionary-content-titles'
import type { DictionarySpan, DictionaryView } from './dictionary-view'

/** One display structure throughout the stream. Values and speech anchors refer to untouched raw text. */
export function DictionaryResult({ view, controls, wordHover, targetLanguage }: { view: DictionaryView; controls: InlineSpeechControls | undefined; wordHover: boolean; targetLanguage: string | undefined }) {
    const titles = dictionaryContentTitles(targetLanguage)
    const speech = (id: string | undefined): ReactNode => {
        const anchor = id && controls?.document.anchors.find(value => value.id === id)
        return anchor && controls ? <InlineSpeechButton anchor={anchor} controls={controls} /> : null
    }
    const text = (value: DictionarySpan, hover = true): ReactNode => <span data-ai-result-text="" data-ai-word-text={wordHover && hover ? '' : undefined} data-result-start={value.start} data-result-end={value.end}>{value.text}</span>
    return <div className="dictionary-result" data-dictionary-profile={view.profile} data-dictionary-complete={view.complete}>
        {view.headword ? <div className="dictionary-term">{text(view.headword)}</div> : null}
        {view.phonetic ? <div className="dictionary-phonetic">{text(view.phonetic, false)}{speech(view.wordAnchorId)}</div> : null}
        {view.originalForm ? <p className="dictionary-muted dictionary-original-form">{titles.originalForm}{text(view.originalForm)}</p> : null}
        {view.sections.map(section => section.text ? <section key={section.kind} className="dictionary-definition" aria-label={titles[section.kind]}>
            {section.kind !== 'meanings' ? <h3>{titles[section.kind]}</h3> : null}<p>{text(section.text)}</p>
        </section> : null)}
        {view.examples.length ? <section className="dictionary-examples" aria-label={titles.examples}>
            {view.examples.map(example => <div key={example.ordinal}><p>{text(example.sentence)}{speech(example.anchorId)}</p>{example.translation ? <p className="dictionary-example-translation">{text(example.translation)}</p> : null}</div>)}
        </section> : null}
        {view.etymology ? <section className="dictionary-etymology" aria-label={titles.etymology}><h3>{titles.etymology}</h3><p>{text(view.etymology)}</p></section> : null}
        {view.tail ? <div className="dictionary-tail">{text(view.tail, view.complete)}</div> : null}
    </div>
}
