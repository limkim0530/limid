import { CONSENT_STORAGE_KEY, consentResponseSchema, type ConsentRequest } from '@limid/contracts/consent'
import { invalidResponse } from './request-error'
import { observeLocalKeys, type StorageChangeEvents } from './storage-changes'

/** Settings page and side panel: whether the user agreed to where their data goes. */
export interface ConsentClient {
    load: () => Promise<boolean>
    /** Agrees or withdraws, and answers with what is stored afterwards. */
    set: (accepted: boolean) => Promise<boolean>
    subscribe: (listener: () => void) => () => void
}

export function createConsentClient(send: (request: ConsentRequest) => Promise<unknown>, events?: StorageChangeEvents): ConsentClient {
    const call = async (request: ConsentRequest): Promise<boolean> => {
        const parsed = consentResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The agreement could not be read or saved.')
        return parsed.data.payload.accepted
    }
    return {
        load: () => call({ version: 1, type: 'consent.get' }),
        set: (accepted) => call({ version: 1, type: 'consent.set', payload: { accepted } }),
        subscribe: (listener) => observeLocalKeys([CONSENT_STORAGE_KEY], listener, events),
    }
}
