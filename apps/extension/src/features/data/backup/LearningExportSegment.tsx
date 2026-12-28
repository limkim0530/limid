import { useEffect, useRef, useState } from 'react'
import { isPublicErrorCarrier } from '../../../i18n/describe-error'
import { optionsMessages } from '../../../i18n/messages/options'
import { useMessages } from '../../../i18n/react'
import type { VocabularyExportFormat } from './build-vocabulary-export'
import type { BackupState } from './use-backup'
import { useGeneralExit, type SettingsVisibleScope } from '../../settings/general-section-context'
import { canFocusSettingsTarget } from '../../settings/use-settings-focus'
import { SegmentedControl } from '../../../ui/SegmentedControl'

/** A learning file has its own format and outcome, but shares the Data transfer gate. */
export function LearningExportSegment({ state, dirty }: { state: BackupState; dirty: boolean }) {
    const t = useMessages(optionsMessages)
    const [format, setFormat] = useState<VocabularyExportFormat>('csv')
    const buttonRef = useRef<HTMLButtonElement>(null)
    const focusRef = useRef<{ restore: boolean; moved: boolean; visible: SettingsVisibleScope | undefined } | undefined>(undefined)
    useGeneralExit(() => { focusRef.current = undefined })
    const result = state.vocabularyExport
    const busy = state.exporting || state.importing || state.choosingFile

    useEffect(() => {
        const moved = (event: FocusEvent): void => {
            if (focusRef.current && event.target !== buttonRef.current && event.target !== document.body) focusRef.current.moved = true
        }
        document.addEventListener('focusin', moved)
        return () => { document.removeEventListener('focusin', moved); focusRef.current = undefined }
    }, [])
    useEffect(() => {
        if (result.status === 'running') return
        const attempt = focusRef.current
        focusRef.current = undefined
        if (result.status !== 'idle' && attempt?.restore && !attempt.moved && attempt.visible?.current() !== false && !busy
            && (document.activeElement === document.body || document.activeElement === buttonRef.current) && canFocusSettingsTarget(buttonRef.current)) buttonRef.current.focus()
    }, [result, busy])

    const run = (): void => {
        if (!state.canStart()) return
        focusRef.current = { restore: document.activeElement === buttonRef.current, moved: false, visible: state.scope }
        void state.exportVocabulary(format)
    }
    const status = result.status === 'running'
        ? result.progress.stage === 'transfer' ? t.t('vocabularyExport.readingProgress', result.progress)
            : t.t(result.progress.stage === 'capture' ? 'vocabularyExport.reading' : 'vocabularyExport.preparing')
        : result.status === 'empty' ? t.t('vocabularyExport.empty')
            : result.status === 'download-started' ? t.t('vocabularyExport.downloadStarted', { count: result.count, format: result.format === 'csv' ? 'CSV' : 'Anki' }) : ''
    const errorKey = result.status === 'failed' && isPublicErrorCarrier(result.failure) ? `vocabularyExport.error.${result.failure.error.reason ?? ''}` : ''
    const failure = errorKey && t.has(errorKey) ? t.t(errorKey) : t.t('vocabularyExport.failed')
    return (
        <div className="ui-group" data-backup-segment="vocabulary-export" aria-busy={busy}>
            <div className="ui-group-head"><h4 className="ui-group-label">{t.t('vocabularyExport.title')}</h4><p className="hint" data-vocabulary-export-count>{state.counts.vocabulary === undefined ? t.t('backup.unknownCount') : t.t('vocabularyExport.count', { count: state.counts.vocabulary })}</p></div>
            <div className="ui-card ui-card-padded stack">
                <div className="row learning-export-controls">
                    <SegmentedControl name="vocabulary-export-format" label={t.t('vocabularyExport.format')} value={format} disabled={dirty || busy}
                        options={[{ value: 'csv', label: t.t('vocabularyExport.csv') }, { value: 'anki', label: t.t('vocabularyExport.anki') }]}
                        onChange={next => { if (state.canStart()) setFormat(next) }} />
                    <button ref={buttonRef} type="button" className="learning-export-button" disabled={dirty || busy} onClick={run}>{t.t('vocabularyExport.export')}</button>
                </div>
                {dirty ? <p className="hint">{t.t('backup.saveFirst')}</p> : null}
                <p className="hint">{t.t('vocabularyExport.hint')}</p>
                <p className="hint" data-vocabulary-export-format-hint>{t.t(format === 'csv' ? 'vocabularyExport.csvHint' : 'vocabularyExport.ankiHint')}</p>
                {status ? <p className="hint" role="status" aria-live="polite" data-vocabulary-export-status>{status}</p> : null}
                {result.status === 'failed' ? <p className="alert" role="alert">{failure}</p> : null}
            </div>
        </div>
    )
}
