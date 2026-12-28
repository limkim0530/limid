import { managementResponseSchema, SettingsConflictError, type ManagementRequest, type Settings } from '@limid/contracts'
import { invalidResponse, RequestError } from './request-error'

export interface SettingsClient {
    load(): Promise<Settings>
    save(settings: Settings): Promise<Settings>
    /** Removes every stored setting; resolves with the defaults. */
    reset(): Promise<Settings>
    subscribe(listener: () => void): () => void
}

export function createSettingsClient(send: (request: ManagementRequest) => Promise<unknown>): SettingsClient {
    const call = async (request: ManagementRequest): Promise<Settings> => {
        const parsed = managementResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The settings service returned an invalid response.')
        const response = parsed.data
        if (response.type === 'management.conflict') throw new SettingsConflictError()
        if (response.type === 'error') throw new RequestError(response.payload.error)
        if (response.type !== 'management.settings') throw invalidResponse('The settings service returned an unexpected response.')
        return response.payload
    }
    return {
        load: () => call({ version: 1, type: 'management.settings.get' }),
        save: (settings) => call({ version: 1, type: 'management.settings.save', payload: settings }),
        reset: () => call({ version: 1, type: 'management.settings.reset' }),
        subscribe(listener) {
            const onChanged = (changes: Record<string, unknown>, area: string): void => {
                if (area === 'local' && 'settings' in changes) listener()
            }
            chrome.storage.onChanged.addListener(onChanged)
            return () => chrome.storage.onChanged.removeListener(onChanged)
        },
    }
}
