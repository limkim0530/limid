import type { RemoteCatalogSnapshot } from '@limid/contracts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { savedAppearance } from '../../src/features/appearance/saved-appearance'
import { ConsentGate } from '../../src/features/consent/ConsentGate'
import { PageBoundary } from '../../src/features/errors/ErrorBoundary'
import { createPackagedCatalog } from '../../src/platform/chrome/packaged-catalog'
import { createBackupClient } from '../../src/platform/chrome/runtime/backup-client'
import { createLastBackupClient } from '../../src/platform/chrome/runtime/backup-reminder-client'
import { createCatalogClient } from '../../src/platform/chrome/runtime/catalog-client'
import { createConsentClient } from '../../src/platform/chrome/runtime/consent-client'
import { createDiagnosticsClient } from '../../src/platform/chrome/runtime/diagnostics-client'
import { createHistoryClient } from '../../src/platform/chrome/runtime/history-client'
import { createProviderOptionsSubscription } from '../../src/platform/chrome/runtime/options-provider-navigation'
import { createProviderModelsClient } from '../../src/platform/chrome/runtime/provider-models-client'
import { createFailureReport, watchFailures } from '../../src/platform/chrome/runtime/report-failure'
import { createSettingsClient } from '../../src/platform/chrome/runtime/settings-client'
import { createSyncClient } from '../../src/platform/chrome/runtime/sync-client'
import { createTranslationPortClient } from '../../src/platform/chrome/runtime/translation-port-client'
import { createVocabularyClient } from '../../src/platform/chrome/runtime/vocabulary-client'
import { createWebSpeechSynthesizer } from '../../src/platform/web-speech/web-speech-synthesizer'
import { App } from './App'
import './options.css'
import '../../src/ui/page-controls/page-controls.css'
import '../../src/features/consent/consent.css'

// `zod/mini` registers no default locale. This page shows issue messages, so `App` installs the locale that matches
// the interface language (`src/i18n/zod-locale.ts`); the worker keeps the bare fallback and reports failures by
// sub-code.

const container = document.getElementById('root')
if (!container) {
    throw new Error('Options root element missing')
}

// The e2e build lets the fixture server stand in for models.dev; production has no such seam.
const catalogOptions = import.meta.env.MODE === 'e2e'
    ? await chrome.storage.local.get('e2eCatalogUrl').then((items) => (typeof items.e2eCatalogUrl === 'string' ? { url: items.e2eCatalogUrl } : {}))
    : {}

const reportFailure = createFailureReport('options')
watchFailures(window, reportFailure)
const about = { version: chrome.runtime.getManifest().version, diagnostics: createDiagnosticsClient() }
const consent = createConsentClient((message) => chrome.runtime.sendMessage(message))

const root = createRoot(container)
const render = (packagedCatalog: RemoteCatalogSnapshot | undefined): void => { root.render(
    <StrictMode>
        <PageBoundary onError={reportFailure}><ConsentGate client={consent} savedAppearance={savedAppearance}><App
            settings={createSettingsClient((message) => chrome.runtime.sendMessage(message))}
            providersNavigation={createProviderOptionsSubscription(chrome.tabs, chrome.runtime)}
            catalog={createCatalogClient((message) => chrome.runtime.sendMessage(message))}
            packagedCatalog={packagedCatalog}
            catalogOptions={catalogOptions}
            connectionTest={createTranslationPortClient({ connect: () => chrome.runtime.connect({ name: 'translation.v1' }) })}
            modelsClient={createProviderModelsClient(name => chrome.runtime.connect({ name }))}
            history={createHistoryClient((message) => chrome.runtime.sendMessage(message))}
            vocabulary={createVocabularyClient((message) => chrome.runtime.sendMessage(message))}
            backup={createBackupClient((message) => chrome.runtime.sendMessage(message))}
            lastBackup={createLastBackupClient((message) => chrome.runtime.sendMessage(message))}
            consent={consent}
            about={about}
            sync={createSyncClient((message) => chrome.runtime.sendMessage(message))}
            speech={createWebSpeechSynthesizer()}
            openShortcuts={() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
            createId={() => crypto.randomUUID()}
            savedAppearance={savedAppearance}
        /></ConsentGate></PageBoundary>
    </StrictMode>,
) }

// The model catalog comes first, so that a model is never shown as unknown for a moment. Without it the page still
// opens. No top-level `await`: the bundler then splits the scripts all pages share into more, larger pieces.
void createPackagedCatalog()().catch((error: unknown) => { reportFailure(error); return undefined }).then(render)
