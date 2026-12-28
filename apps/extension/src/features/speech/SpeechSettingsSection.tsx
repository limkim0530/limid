import { PageSelect } from '../../ui/page-controls/PageSelect'
import { SPEECH_MAX_RATE, SPEECH_MIN_RATE, type SpeechSettings } from '@limid/contracts'
import { SUPPORTED_LANGUAGE_CODES } from '@limid/core'
import { speechLanguageTag } from '@limid/core/speech'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { languageOptions } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useLocale, useMessages } from '../../i18n/react'
import { regularVoicesFirst, type SpeechSynthesizer, type SpeechVoiceInfo } from '../../platform/web-speech/web-speech-synthesizer'
import { speechSampleText } from './speech-language'
import { useSpeech, type SpeechOperation } from './use-speech'
import { useGeneralExit, useGeneralSection } from '../settings/general-section-context'
import { SettingsRow } from '../settings/SettingsRow'
import { PlusIcon, SpeakerIcon, StopIcon, TrashIcon } from '../../ui/icons'
import { RangeSlider } from '../../ui/RangeSlider'

interface VoiceOption {
    voiceURI: string
    name: string
    lang: string
    localService: boolean
}

function normalizeTag(tag: string): string {
    return tag.replace('_', '-').toLowerCase()
}

export function SpeechSettingsSection({ value, onChange, synthesizer, disabled = false }: { disabled?: boolean; value: SpeechSettings; onChange: (value: SpeechSettings) => void; synthesizer: SpeechSynthesizer }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const locale = useLocale()
    const languages = useMemo(() => languageOptions(locale), [locale])
    const [voices, setVoices] = useState<SpeechVoiceInfo[]>([])
    const reader = useSpeech(synthesizer, value)
    const active = useRef<{ preference: SpeechSettings['voices'][number]; operation: SpeechOperation } | undefined>(undefined)
    const preview = active.current
    const previewRow = preview && (value.voices.find(row => row === preview.preference)
        ?? value.voices.find(row => row.language === preview.preference.language && row.voiceURI === preview.preference.voiceURI))
    const stopPreview = (): void => {
        const preview = active.current
        active.current = undefined
        if (preview) reader.stop(preview.operation)
    }
    const scope = useGeneralSection()
    useGeneralExit(stopPreview)
    useLayoutEffect(() => {
        if (!preview) return
        if (!previewRow) stopPreview()
        else preview.preference = previewRow
    })

    useEffect(() => {
        let cancelled = false
        void synthesizer.voices().then((list) => {
            if (!cancelled) setVoices(list)
        }).catch(() => { if (!cancelled) setVoices([]) })
        return () => {
            cancelled = true
        }
    }, [synthesizer])

    /** The first one is what a new row gets, so an online voice is only there when this device has none. */
    const ordered = (matches: SpeechVoiceInfo[]): SpeechVoiceInfo[] => [...regularVoicesFirst(matches.filter((voice) => voice.localService)), ...regularVoicesFirst(matches.filter((voice) => !voice.localService))]
    const voicesFor = (language: string): SpeechVoiceInfo[] => {
        const wanted = normalizeTag(speechLanguageTag(language))
        const primary = wanted.split('-')[0]
        const exact = voices.filter((voice) => normalizeTag(voice.lang) === wanted)
        if (exact.length > 0) return ordered(exact)
        const family = voices.filter((voice) => normalizeTag(voice.lang).split('-')[0] === primary)
        return ordered(family.length > 0 ? family : voices)
    }
    const optionsFor = (language: string, current: string): VoiceOption[] => {
        const candidates: VoiceOption[] = voicesFor(language)
        return candidates.some((voice) => voice.voiceURI === current) ? candidates : [...candidates, { voiceURI: current, name: t.t('speech.notInstalled', { voice: current }), lang: '', localService: true }]
    }
    const voiceLabel = ({ name, lang, localService }: VoiceOption): string => {
        const voice = name + (lang ? ` (${lang})` : '')
        return localService ? voice : t.t('speech.online', { voice })
    }
    const update = (index: number, patch: Partial<SpeechSettings['voices'][number]>): void => {
        if (!scope.canStart()) return
        const row = value.voices[index]
        if (row && row === active.current?.preference && (patch.language !== undefined && patch.language !== row.language
            || patch.voiceURI !== undefined && patch.voiceURI !== row.voiceURI)) stopPreview()
        onChange({ ...value, voices: value.voices.map((voice, position) => (position === index ? { ...voice, ...patch } : voice)) })
    }
    const addVoice = (): void => {
        if (!scope.canStart()) return
        const used = new Set(value.voices.map((voice) => voice.language))
        const language = SUPPORTED_LANGUAGE_CODES.find((code) => !used.has(code)) ?? 'en'
        const first = voicesFor(language)[0]
        if (!first) return
        onChange({ ...value, voices: [...value.voices, { language, voiceURI: first.voiceURI }] })
    }

    return (
        <section className="stack speech-section" aria-label={t.t('speech.label')}>
            <h3 className="sr-only">{t.t('speech.title')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('speech.speed')} htmlFor="settings-speech-rate">
                    <RangeSlider id="settings-speech-rate" label={t.t('speech.rate')} min={SPEECH_MIN_RATE} max={SPEECH_MAX_RATE} step={0.1} value={value.rate} text={`${value.rate.toFixed(1)}×`} onChange={(rate) => onChange({ ...value, rate })} />
                </SettingsRow>
                {!synthesizer.available ? <p className="hint card-note">{t.t('speech.unavailable')}</p> : null}
            </div>
            <div className="ui-group">
                <div className="ui-group-head">
                    <h3 className="ui-group-label">{t.t('speech.preferredVoices')}</h3>
                    <button type="button" className="quiet small" disabled={!voices.length || value.voices.length >= 100} onClick={addVoice}><PlusIcon />{t.t('speech.addLanguage')}</button>
                </div>
                <div className="ui-card ui-card-padded stack">
                    <p className="hint">{t.t('speech.hint')} {voices.length ? t.t('speech.installed', { count: voices.length }) : t.t('speech.noVoices')}</p>
                    {value.voices.map((preference, index) => {
                        const speaking = preference === previewRow && reader.state.status === 'speaking' && reader.state.operation === preview?.operation
                        return (
                        <div className="row voice-row" key={index}>
                            <label className="field">{t.t('speech.voiceLanguage')}<PageSelect label={t.t('speech.voiceLanguage')} value={preference.language}
                                disabled={disabled} scope={[scope.identity, index, preference.language, preference.voiceURI]} canStart={() => scope.canStart()}
                                onChange={(selectedValue) => update(index, { language: selectedValue, voiceURI: voicesFor(selectedValue)[0]?.voiceURI ?? preference.voiceURI })}
                                options={languages.map(([code, name]) => ({ value: code, label: name }))} /></label>
                            <label className="field">{t.t('speech.voice')}<PageSelect label={t.t('speech.voice')} value={preference.voiceURI}
                                disabled={disabled} scope={[scope.identity, index, preference.language, preference.voiceURI]} canStart={() => scope.canStart()}
                                onChange={(selectedValue) => update(index, { voiceURI: selectedValue })}
                                options={optionsFor(preference.language, preference.voiceURI).map(voice => ({ value: voice.voiceURI, label: voiceLabel(voice) }))} /></label>
                            <div className="row voice-actions"><button type="button" className="quiet" aria-pressed={speaking} disabled={!synthesizer.available} onClick={() => {
                                if (!scope.canStart()) return
                                const current = reader.getState(), preview = active.current
                                if (preview?.preference === preference && current.status === 'speaking' && current.operation === preview.operation) stopPreview()
                                else active.current = { preference, operation: reader.speak('result', speechSampleText(preference.language), preference.language) }
                            }}>{speaking ? <StopIcon /> : <SpeakerIcon />}{speaking ? common.t('action.stop') : t.t('speech.preview')}</button>
                            <button type="button" className="quiet danger" onClick={() => {
                                if (!scope.canStart()) return
                                if (preference === active.current?.preference) stopPreview()
                                onChange({ ...value, voices: value.voices.filter((_voice, position) => position !== index) })
                            }}><TrashIcon />{common.t('action.remove')}</button></div>
                        </div>
                        )
                    })}
                    {reader.state.status === 'failed' ? <p className="hint" role="status">{common.t(`speech.${reader.state.reason ?? 'unknown'}`)}</p> : null}
                    <p className="hint">{t.t('speech.previewHint')}</p>
                </div>
            </div>
        </section>
    )
}
