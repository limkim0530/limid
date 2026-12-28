import { projectWorkbenchSettings, type WorkbenchSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { reconcileSelection } from './reconcile-selection'

const snapshot: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'Unsaved input', sourceLanguage: 'fr', targetLanguage: 'ko', result: 'Earlier result', status: 'completed', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'summarize' }

describe('workspace configuration updates', () => {
    it('retains temporary selections, text and languages when still valid', () => {
        const settings = projectWorkbenchSettings(TEST_SETTINGS)
        settings.translation.targetLanguage = 'de'
        expect(reconcileSelection(snapshot, settings)).toEqual({ snapshot, changed: false })
    })

    it('falls back for deleted models/actions without overwriting the draft', () => {
        const settings = projectWorkbenchSettings(TEST_SETTINGS)
        const result = reconcileSelection({ ...snapshot, modelId: 'deleted', actionId: 'deleted' }, settings)
        expect(result.changed).toBe(true)
        expect(result.snapshot).toMatchObject({ text: 'Unsaved input', sourceLanguage: 'fr', targetLanguage: 'ko', modelId: 'gpt-4o-mini', actionId: 'translate' })
    })

    it('removes stale IDs when the last provider is deleted', () => {
        const settings = projectWorkbenchSettings(TEST_SETTINGS)
        settings.providers = []
        const result = reconcileSelection(snapshot, settings)
        expect(result.snapshot.providerId).toBeUndefined()
        expect(result.snapshot.modelId).toBeUndefined()
        expect(result.snapshot.text).toBe('Unsaved input')
    })
})
