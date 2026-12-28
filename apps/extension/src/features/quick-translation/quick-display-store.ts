import type { RenderingSettings, SettingsProjectionV1, SpeechSettings } from '@limid/contracts'

interface QuickDisplay { speech: SpeechSettings; rendering: RenderingSettings; actions: SettingsProjectionV1['actions']; autoTargets?: SettingsProjectionV1['translation']['autoTargets']; revision?: number; settingsChanged: boolean }

/** Only display fields survive a task activation. Request defaults are never retained here. */
export function createQuickDisplayStore() {
    let snapshot: QuickDisplay = { speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, actions: [], settingsChanged: false }
    let marker: object = {}
    let receivedInitial = false
    const listeners = new Set<() => void>()
    const publish = (next: QuickDisplay): void => { snapshot = next; for (const listener of listeners) listener() }
    const display = (projection: SettingsProjectionV1): Pick<QuickDisplay, 'speech' | 'rendering' | 'actions' | 'autoTargets' | 'revision'> => ({
        speech: { rate: projection.speech.rate, voices: projection.speech.voices.map(({ language, voiceURI }) => ({ language, voiceURI })) },
        rendering: { ...projection.rendering }, actions: projection.actions, autoTargets: { ...projection.translation.autoTargets }, revision: projection.revision,
    })
    return {
        getSnapshot: () => snapshot,
        subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        begin(): object { if (snapshot.settingsChanged) publish({ ...snapshot, settingsChanged: false }); return marker },
        adoptGet(expected: object, projection: SettingsProjectionV1): void { if (marker === expected) publish({ ...display(projection), settingsChanged: snapshot.settingsChanged }) },
        receive(projection: SettingsProjectionV1): void {
            const versionChanged = receivedInitial && snapshot.revision !== projection.revision
            // Even a repeated connection snapshot supersedes an in-flight display read.
            marker = {}
            publish({ ...display(projection), settingsChanged: versionChanged || snapshot.settingsChanged })
            receivedInitial = true
        },
    }
}
export type QuickDisplayStore = ReturnType<typeof createQuickDisplayStore>
