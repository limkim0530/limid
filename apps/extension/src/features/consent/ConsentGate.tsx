import { useEffect, useState, type ReactNode } from 'react'
import { readUiLanguage, resolveLocale } from '../../i18n/locale'
import type { ConsentClient } from '../../platform/chrome/runtime/consent-client'
import type { SavedAppearance } from '../appearance/saved-appearance'
import { ConsentPage } from './ConsentPage'

export interface ConsentGateProps {
    client: ConsentClient
    savedAppearance: Pick<SavedAppearance, 'read'>
    /** Browser UI language; defaults to `chrome.i18n.getUILanguage()`. */
    uiLanguage?: string
    children: ReactNode
}

/** Shows the page only while there is an agreement; without one, the page that asks for it. */
export function ConsentGate({ client, savedAppearance, uiLanguage, children }: ConsentGateProps) {
    const [accepted, setAccepted] = useState<boolean>()
    useEffect(() => {
        let latest = 0
        const read = (): void => {
            const request = ++latest
            void client.load().then(
                (next) => { if (request === latest) setAccepted(next) },
                // Unreadable counts as no agreement, but does not take a page away that is already in use.
                () => { if (request === latest) setAccepted((previous) => previous ?? false) },
            )
        }
        read()
        const stop = client.subscribe(read)
        return () => { latest = -1; stop() }
    }, [client])
    if (accepted === undefined) return null
    if (accepted) return children
    return <ConsentPage locale={resolveLocale(savedAppearance.read()?.language ?? 'auto', uiLanguage ?? readUiLanguage())}
        onAccept={async () => { setAccepted(await client.set(true)) }} />
}
