import type { ReactNode } from 'react'
import { InlineSpeechButton } from './InlineSpeechButton'
import type { InlineSpeechControls } from './inline-speech-controls'
import { dictionaryContentTitles } from './dictionary-content-titles'
import type { DictionarySpan, DictionaryView } from './dictionary-view'

/**
 * The format asks for the part of speech in brackets at the start of each meaning. The word itself comes from the model,
 * in any language, so only the brackets are matched. The limit keeps bracketed prose out.
 */
const PART_OF_SPEECH = /^([ \t]*\[[ \t]*)([^\s[\]][^[\]\r\n]{0,39}?)[ \t]*\]/gm

/** One display structure throughout the stream. Values and speech anchors refer to untouched raw text. */
export function DictionaryResult({ view, controls, wordHover, targetLanguage }: { view: DictionaryView; controls: InlineSpeechControls | undefined; wordHover: boolean; targetLanguage: string | undefined }) {
    const titles = dictionaryContentTitles(targetLanguage)
    const speech = (id: string | undefined): ReactNode => {
        const anchor = id && controls?.document.anchors.find(value => value.id === id)
        return anchor && controls ? <InlineSpeechButton anchor={anchor} controls={controls} /> : null
    }
    const text = (value: DictionarySpan, hover = true, className?: string): ReactNode => <span key={value.start} className={className} data-ai-result-text="" data-ai-word-text={wordHover && hover ? '' : undefined} data-result-start={value.start} data-result-end={value.end}>{value.text}</span>
    const meanings = ({ start, text: body }: DictionarySpan): ReactNode => {
        const parts: ReactNode[] = []
        let cursor = 0
        const add = (from: number, to: number, className?: string): void => {
            if (from < to) parts.push(text({ start: start + from, end: start + to, text: body.slice(from, to) }, !className, className))
        }
        for (const match of body.matchAll(PART_OF_SPEECH)) {
            const [whole, lead = '', label = ''] = match, from = match.index + lead.length
            add(cursor, match.index)
            add(from, from + label.length, 'dictionary-pos')
            cursor = match.index + whole.length
        }
        add(cursor, body.length)
        return parts
    }
    return <div className="dictionary-result" data-dictionary-profile={view.profile} data-dictionary-complete={view.complete}>
        {view.headword ? <div className="dictionary-term">{text(view.headword)}</div> : null}
        {view.phonetic ? <div className="dictionary-phonetic">{text(view.phonetic, false)}{speech(view.wordAnchorId)}</div> : null}
        {view.originalForm ? <p className="dictionary-muted dictionary-original-form">{titles.originalForm}{text(view.originalForm)}</p> : null}
        {view.sections.map(section => section.text ? <section key={section.kind} className="dictionary-definition" aria-label={titles[section.kind]}>
            {section.kind !== 'meanings' ? <h3>{titles[section.kind]}</h3> : null}<p>{section.kind === 'meanings' ? meanings(section.text) : text(section.text)}</p>
        </section> : null)}
        {view.etymology ? <section className="dictionary-etymology" aria-label={titles.etymology}><h3>{titles.etymology}</h3><p>{text(view.etymology)}</p></section> : null}
        {view.examples.length ? <section className="dictionary-examples" aria-label={titles.examples}><h3>{titles.examples}</h3>
            {view.examples.map(example => <div key={example.ordinal}><p>{text(example.sentence)}{speech(example.anchorId)}</p>{example.translation ? <p className="dictionary-example-translation">{text(example.translation)}</p> : null}</div>)}
        </section> : null}
        {view.tail ? <div className="dictionary-tail">{text(view.tail, view.complete)}</div> : null}
    </div>
}
