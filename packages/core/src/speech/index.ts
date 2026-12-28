/**
 * Speech helpers as a separate entry point so UI bundles that only read
 * aloud (the Quick UI) do not pull the prompt/contract modules along.
 */
export * from './split-speech-text'
export * from './guess-language-by-script'
export * from '../language/speech-language-tags'
export * from './parse-dictionary-document'
export * from './parse-inline-speech'
