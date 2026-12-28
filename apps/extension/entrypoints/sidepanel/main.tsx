import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { savedAppearance } from '../../src/features/appearance/saved-appearance'
import { ConsentGate } from '../../src/features/consent/ConsentGate'
import { PageBoundary } from '../../src/features/errors/ErrorBoundary'
import { createBackupReminderClient } from '../../src/platform/chrome/runtime/backup-reminder-client'
import { createConsentClient } from '../../src/platform/chrome/runtime/consent-client'
import { createHistoryClient } from '../../src/platform/chrome/runtime/history-client'
import { createProviderOptionsNavigator } from '../../src/platform/chrome/runtime/options-provider-navigation'
import { forwardEscape } from '../../src/platform/chrome/runtime/region-overlay-link'
import { createFailureReport, watchFailures } from '../../src/platform/chrome/runtime/report-failure'
import { createRuntimeRequestClient } from '../../src/platform/chrome/runtime/runtime-request-client'
import { createTranslationPortClient } from '../../src/platform/chrome/runtime/translation-port-client'
import { createVocabularyClient } from '../../src/platform/chrome/runtime/vocabulary-client'
import { createWorkbenchClient } from '../../src/platform/chrome/runtime/workbench-client'
import { createWebSpeechSynthesizer } from '../../src/platform/web-speech/web-speech-synthesizer'
import { App } from './App'
import './sidepanel.css'
import '../../src/ui/page-controls/page-controls.css'
import '../../src/features/consent/consent.css'

const container = document.getElementById('root')
if (!container) throw new Error('Side panel root element missing')

const reportFailure = createFailureReport('side-panel')
watchFailures(window, reportFailure)
const consent = createConsentClient((message) => chrome.runtime.sendMessage(message))
void chrome.windows.getCurrent().then(({ id }) => forwardEscape(id))

createRoot(container).render(<StrictMode><PageBoundary onError={reportFailure}><ConsentGate client={consent} savedAppearance={savedAppearance}><App
    workbench={createWorkbenchClient((message) => chrome.runtime.sendMessage(message))}
    runtime={createRuntimeRequestClient((message) => chrome.runtime.sendMessage(message))}
    providersNavigation={createProviderOptionsNavigator(chrome.tabs, chrome.runtime)}
    translation={createTranslationPortClient({ connect: () => chrome.runtime.connect({ name: 'translation.v1' }) })}
    history={createHistoryClient((message) => chrome.runtime.sendMessage(message))}
    vocabulary={createVocabularyClient((message) => chrome.runtime.sendMessage(message))}
    speech={createWebSpeechSynthesizer()}
    backupReminder={createBackupReminderClient((message) => chrome.runtime.sendMessage(message))}
    savedAppearance={savedAppearance}
/></ConsentGate></PageBoundary></StrictMode>)
