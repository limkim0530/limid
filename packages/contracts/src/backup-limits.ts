/** Shared file/data budget and file identification; importing them never brings in the backup file schema. */
export const MAX_BACKUP_FILE_BYTES = 64 * 1024 * 1024
export const BACKUP_FORMAT = 'limid-backup' as const
export const BACKUP_FORMAT_VERSION = 2 as const
export const ENCRYPTED_KEYS_ALGORITHM = 'PBKDF2-SHA256/AES-256-GCM' as const
/** Of the passphrase that encrypts API keys. */
export const MIN_PASSPHRASE_LENGTH = 8
