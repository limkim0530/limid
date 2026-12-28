import type { Settings } from '@limid/contracts'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { SyncClient } from '../../platform/chrome/runtime/sync-client'
import type { SettingsMutationLease } from '../settings/settings-read-owner'
import { BackupSection, type BackupReminderSetting, type BackupSectionOptions } from './backup/BackupSection'
import type { BackupClients } from './backup/use-backup'
import { SyncSection } from './sync/SyncSection'

export interface DataSectionProps {
    backup: BackupClients
    /** Unsaved page edits block export and import. */
    dirty: boolean
    onSettingsImported: (next: Settings) => void
    settingsBusy?: boolean | undefined
    beginSettingsImport?: (() => SettingsMutationLease | undefined) | undefined
    backupOptions?: BackupSectionOptions | undefined
    onImportStateChange?: (loaded: boolean) => void
    reminder: BackupReminderSetting
    sync?: SyncClient | undefined
}

/** The "Backup & sync" page: sync, JSON backup, vocabulary learning export, then import. */
export function DataSection({ backup, dirty, onSettingsImported, backupOptions, settingsBusy, beginSettingsImport, onImportStateChange, reminder, sync }: DataSectionProps) {
    const t = useMessages(optionsMessages)
    return (
        <section className="stack data-section" aria-labelledby="data-heading">
            <h3 id="data-heading" className="sr-only">{t.t('general.group.data')}</h3>
            {sync ? <SyncSection client={sync} dirty={dirty} /> : null}
            <BackupSection clients={backup} dirty={dirty} settingsBusy={settingsBusy} beginSettingsImport={beginSettingsImport} onSettingsImported={onSettingsImported} options={backupOptions} onImportStateChange={onImportStateChange} reminder={reminder} />
        </section>
    )
}
