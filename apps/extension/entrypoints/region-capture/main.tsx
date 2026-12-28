import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PageBoundary } from '../../src/features/errors/ErrorBoundary'
import { createRegionCaptureClient } from '../../src/features/region-capture/client'
import { openCapture } from '../../src/features/region-capture/open-capture'
import { RegionCaptureRoot } from '../../src/features/region-capture/RegionCaptureRoot'
import { resolveLocale } from '../../src/i18n/locale'
import { acceptEscape } from '../../src/platform/chrome/runtime/region-overlay-link'
import { createFailureReport, watchFailures } from '../../src/platform/chrome/runtime/report-failure'
import { createRuntimeRequestClient } from '../../src/platform/chrome/runtime/runtime-request-client'
import { createTranslationPortClient } from '../../src/platform/chrome/runtime/translation-port-client'
import '../../src/features/region-capture/region-capture.css'

/**
 * Area recognition overlay: an extension page framed by the mount script in the page's top layer.
 * The page itself never sees the capture, the recognized text or the translation.
 */
const container = document.getElementById('root')
if (!container) throw new Error('Area overlay root element missing')

const reportFailure = createFailureReport('area')
watchFailures(window, reportFailure)

// The embedder focused our frame before this document existed, which leaves it without key events: Esc must
// work before the first click.
window.focus()

const client = createRegionCaptureClient((message) => chrome.runtime.sendMessage(message), (message) => window.parent.postMessage(message, '*'))
// Esc leaves at any time, even before the capture arrives; the card's own scrollers keep the wheel.
window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    client.close()
})
acceptEscape(() => client.close())
window.addEventListener('wheel', (event) => {
    if (!(event.target instanceof Element && event.target.closest('.region-card'))) event.preventDefault()
}, { passive: false })
window.addEventListener('touchmove', (event) => {
    if (!(event.target instanceof Element && event.target.closest('.region-card'))) event.preventDefault()
}, { passive: false })

const root = createRoot(container)
void openCapture(client, location.hash.slice(1)).then((opened) => {
    root.render(<StrictMode><PageBoundary onError={reportFailure}><RegionCaptureRoot
        opened={opened}
        fallbackLocale={resolveLocale('auto', chrome.i18n.getUILanguage())}
        client={client}
        runtime={createRuntimeRequestClient((message) => chrome.runtime.sendMessage(message))}
        translation={createTranslationPortClient({ connect: () => chrome.runtime.connect({ name: 'translation.v1' }) })}
        connect={() => chrome.runtime.connect({ name: 'recognition.v1' })}
    /></PageBoundary></StrictMode>)
})
