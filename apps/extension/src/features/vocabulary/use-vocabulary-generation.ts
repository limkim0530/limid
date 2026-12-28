import { languageCodeSchema, vocabularyGenerationWordsSchema, type AutoTargets, type VocabularyGenerationWord } from '@limid/contracts'
import { isVocabularyGenerationAction, type VocabularyGenerationAction } from '@limid/core/vocabulary-generation'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'

export interface VocabularyGenerationSelection {
    actionId: VocabularyGenerationAction
    text: string
    sourceLanguage: string
    targetLanguage: string
    /** The exact visible selection and its source must still own this acceptance. */
    current(): boolean
}

export interface VocabularyGenerationView {
    phase: 'loading' | 'ready' | 'failed' | 'cancelled'
    items: VocabularyGenerationWord[]
    selected: ReadonlySet<string>
    mode: VocabularyGenerationAction
    targetLanguage: string
    loaded: boolean
    stale: boolean
    error?: unknown
}

interface GenerationOptions {
    client: Pick<VocabularyClient, 'generationWords' | 'subscribe'>
    getDefaults: () => { sourceLanguage: string; targetLanguage: string; autoTargets?: AutoTargets | undefined }
    onInvalidate?: () => void
}

/** Explicit reads own a layout lifetime and an independent ticket; notifications never re-read. */
export function useVocabularyGeneration(options: GenerationOptions) {
    const latest = useRef(options)
    latest.current = options
    const source = useMemo(() => ({ client: options.client }), [options.client])
    const sourceRef = useRef(source)
    sourceRef.current = source
    const [state, setState] = useState<{ owner: object; view: VocabularyGenerationView }>()
    const generation = useMemo(() => {
        let lifecycle: object | undefined
        let sequence = 0
        let view: VocabularyGenerationView | undefined
        let languageDefaulted = false
        const current = (): boolean => lifecycle !== undefined && sourceRef.current === source
        const publish = (next: VocabularyGenerationView | undefined): void => {
            view = next
            latest.current.onInvalidate?.()
            setState(lifecycle && next ? { owner: lifecycle, view: next } : undefined)
        }
        const retire = (): void => { sequence += 1 }
        const read = async (): Promise<void> => {
            if (!current() || !view || view.phase === 'loading') return
            retire()
            const token = sequence
            const owner = lifecycle
            publish({ ...view, phase: 'loading', error: undefined })
            const matches = (): boolean => current() && lifecycle === owner && sequence === token && view !== undefined
            try {
                const items = vocabularyGenerationWordsSchema.parse(await source.client.generationWords())
                if (!matches() || !view) return
                let targetLanguage = view.targetLanguage
                if (!languageDefaulted) {
                    const defaults = latest.current.getDefaults()
                    const common = items[0]?.sourceLanguage
                    targetLanguage = common && common !== 'auto' && items.every(item => item.sourceLanguage === common)
                        ? common : defaults.sourceLanguage !== 'auto' ? defaults.sourceLanguage
                            : defaults.targetLanguage === 'auto' ? defaults.autoTargets?.first ?? 'zh-Hans' : defaults.targetLanguage
                    languageDefaulted = true
                }
                publish({ ...view, phase: 'ready', items, selected: new Set(items.map(item => item.id)), targetLanguage, loaded: true, stale: false, error: undefined })
            } catch (error) {
                if (matches() && view) publish({ ...view, phase: 'failed', error })
            }
            // Only current terminals publish. There is no old finally that can clear a newer busy state.
        }
        const changed = (): void => {
            if (!current() || !view) return
            retire()
            publish({ ...view, phase: view.loaded ? 'ready' : 'cancelled', stale: true, error: undefined })
        }
        return {
            activate(): () => void {
                const owner = {}
                lifecycle = owner
                retire()
                view = undefined
                languageDefaulted = false
                setState(undefined)
                const unsubscribe = source.client.subscribe(changed)
                return () => {
                    unsubscribe()
                    if (lifecycle === owner) { lifecycle = undefined; retire(); view = undefined }
                }
            },
            owns(owner: object): boolean { return current() && lifecycle === owner },
            open(): void {
                if (!current() || view) return
                const defaults = latest.current.getDefaults()
                languageDefaulted = false
                publish({ phase: 'ready', items: [], selected: new Set(), mode: 'big-bang', targetLanguage: defaults.targetLanguage === 'auto' ? defaults.autoTargets?.first ?? 'zh-Hans' : defaults.targetLanguage, loaded: false, stale: false })
                void read()
            },
            close(): void { if (current()) { retire(); publish(undefined) } },
            refresh: read,
            cancel(): void {
                if (!current() || view?.phase !== 'loading') return
                retire()
                publish({ ...view, phase: 'cancelled', error: undefined })
            },
            mode(mode: string): void {
                if (!current() || !view || !isVocabularyGenerationAction(mode) || mode === view.mode) return
                publish({ ...view, mode })
            },
            language(targetLanguage: string): void {
                if (!current() || !view || !languageCodeSchema.safeParse(targetLanguage).success) return
                languageDefaulted = true
                if (targetLanguage !== view.targetLanguage) publish({ ...view, targetLanguage })
            },
            toggle(id: string, checked: boolean): void {
                if (!current() || !view || view.phase === 'loading' || !view.items.some(item => item.id === id)) return
                const selected = new Set(view.selected)
                if (checked) selected.add(id)
                else selected.delete(id)
                publish({ ...view, selected })
            },
            capture(): VocabularyGenerationSelection | undefined {
                if (!current() || !view || view.phase === 'loading' || !view.loaded || !languageCodeSchema.safeParse(view.targetLanguage).success) return undefined
                const captured = view
                const owner = lifecycle
                const items = captured.items.filter(item => captured.selected.has(item.id))
                const first = items[0]
                if (!first) return undefined
                const common = first.sourceLanguage
                return {
                    actionId: view.mode, text: items.map(item => item.term).join('\n'), targetLanguage: view.targetLanguage,
                    sourceLanguage: common !== 'auto' && items.every(item => item.sourceLanguage === common) ? common : 'auto',
                    current: () => current() && lifecycle === owner && view === captured,
                }
            },
        }
    }, [source])
    useLayoutEffect(() => generation.activate(), [generation])
    const view = state && generation.owns(state.owner) ? state.view : undefined
    return { ...generation, view }
}
