import type { RemoteCatalogSnapshot } from '@limid/contracts'
import { mapModelsDevCatalog } from '@limid/model-capabilities/remote'
import { TranslationError } from '@limid/core'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CatalogClient } from '../../platform/chrome/runtime/catalog-client'
import { fetchModelsDev } from './fetch-models-dev'

export type CatalogNotice = 'catalog.updated' | 'catalog.unchanged' | 'catalog.cleared'

export interface CatalogState {
    /** Undefined until the first load answered; the stored snapshot afterwards, or undefined when none is stored. */
    snapshot: RemoteCatalogSnapshot | undefined
    loaded: boolean
    busy: boolean
    notice: CatalogNotice | undefined
    /** Raw failure cause; worded at render time so a language change re-translates it. */
    failure: unknown
    refresh: () => Promise<void>
    clear: () => Promise<void>
    invalidate: () => void
    /** Latest local cache read; waits for an issued write without another download. */
    reload: () => void
}

export interface UseCatalogOptions {
    /** Test seam: where to download from instead of models.dev. */
    url?: string | undefined
    fetch?: typeof globalThis.fetch
    now?: () => Date
}

export interface UseCatalogScope {
    owner: { current(): boolean; busy(): boolean; captureLifecycle(): { current(): boolean } }
    canStart(): boolean
    /** Undefined outside Providers; independent of the selected Provider. */
    getVisit(): number | undefined
}

interface CatalogView {
    lifecycle: object
    snapshot: RemoteCatalogSnapshot | undefined
    loaded: boolean
    busy: boolean
    notice: CatalogNotice | undefined
    failure: unknown
}
interface CatalogOperation {
    lifecycle: object
    sequence: number
    owner: UseCatalogScope['owner'] | undefined
    settingsLife: { current(): boolean } | undefined
    visit: number
    controller: AbortController | undefined
}

function catalogFailure(reason: unknown): unknown {
    return reason instanceof TranslationError ? { error: reason.toPublicError() } : reason ?? new Error('Catalog operation failed.')
}

/**
 * Options-page state for the remote capability catalog.
 * Refresh: conditional download → map → hand the snapshot to the worker; the
 * stored snapshot the worker answers with becomes the page's `remote` layer.
 */
export function useCatalog(client: CatalogClient, options: UseCatalogOptions = {}, scope?: UseCatalogScope): CatalogState {
    const latest = useRef({ options, scope })
    latest.current = { options, scope }
    const sourceRef = useRef(client)
    sourceRef.current = client
    const [state, setState] = useState<CatalogView>()
    const catalog = useMemo(() => {
        let lifecycle: object | undefined
        let view: CatalogView | undefined
        let readSequence = 0
        let operationSequence = 0
        let active: CatalogOperation | undefined
        let writeFence: CatalogOperation | undefined
        let pendingRead = false
        let readFailure = false
        const current = (captured = lifecycle): boolean => captured !== undefined && lifecycle === captured && sourceRef.current === client
        const publish = (patch: Partial<CatalogView>): void => {
            if (!current() || !view) return
            view = { ...view, ...patch }
            setState(view)
        }
        const eligible = (): boolean => {
            const currentScope = latest.current.scope
            return !currentScope || (currentScope.owner.current() && !currentScope.owner.busy() && currentScope.canStart() && currentScope.getVisit() !== undefined)
        }
        const owns = (operation: CatalogOperation): boolean => current(operation.lifecycle) && active === operation && operation.sequence === operationSequence
            && eligible() && latest.current.scope?.owner === operation.owner && (operation.settingsLife?.current() ?? true)
            && (latest.current.scope?.getVisit() ?? (latest.current.scope ? undefined : 0)) === operation.visit
        const invalidate = (render = true): void => {
            const sequence = ++operationSequence
            const previous = active
            active = undefined
            // Abort can synchronously start another operation: retire first, then
            // only clear the retired view if no new operation took ownership.
            previous?.controller?.abort()
            if (render && operationSequence === sequence) publish({ busy: writeFence !== undefined, notice: undefined, ...(!readFailure ? { failure: undefined } : {}) })
        }
        const read = (): void => {
            if (!current() || !lifecycle) return
            const captured = lifecycle
            const sequence = ++readSequence
            readFailure = false
            publish({ loaded: false, notice: undefined, failure: undefined })
            if (writeFence) { pendingRead = true; return }
            pendingRead = false
            void (async () => {
                try {
                    const stored = await client.load()
                    if (current(captured) && readSequence === sequence) publish({ snapshot: stored, loaded: true })
                } catch (reason) {
                    if (current(captured) && readSequence === sequence) {
                        readFailure = true
                        publish({ loaded: true, failure: catalogFailure(reason) })
                    }
                }
            })()
        }
        const begin = (refresh: boolean): CatalogOperation | undefined => {
            if (!current() || !lifecycle || !view?.loaded || active || writeFence || !eligible()) return undefined
            const currentScope = latest.current.scope
            const operation: CatalogOperation = {
                lifecycle, sequence: ++operationSequence, owner: currentScope?.owner,
                settingsLife: currentScope?.owner.captureLifecycle(), visit: currentScope?.getVisit() ?? 0,
                controller: refresh ? new AbortController() : undefined,
            }
            readSequence += 1
            readFailure = false
            active = operation
            publish({ busy: true, notice: undefined, failure: undefined })
            return operation
        }
        const run = async (kind: 'refresh' | 'clear'): Promise<void> => {
            const operation = begin(kind === 'refresh')
            if (!operation) return
            const stale = view?.snapshot
            // A copy stored before pictures were recorded downloads again: a 304 would keep it as it is.
            const etag = stale?.catalog.entries.some(entry => entry.imageInput !== undefined) ? stale.etag : undefined
            const downloadOptions = { ...latest.current.options, etag, signal: operation.controller?.signal }
            try {
                let stored: RemoteCatalogSnapshot | undefined
                if (kind === 'refresh') {
                    const downloaded = await fetchModelsDev(downloadOptions)
                    if (!owns(operation)) return
                    if (downloaded.status === 'unchanged') { publish({ notice: 'catalog.unchanged' }); return }
                    const mapped = mapModelsDevCatalog(downloaded.json, { fetchedAt: downloaded.fetchedAt, etag: downloaded.etag })
                    if (!owns(operation)) return
                    if (!mapped.ok) throw new TranslationError('CONFIG_INVALID', mapped.issues[0] ?? 'The model catalog is not in a supported shape.', { reason: 'catalog-invalid' })
                    writeFence = operation
                    stored = await client.save(mapped.snapshot)
                } else {
                    if (!owns(operation)) return
                    writeFence = operation
                    stored = await client.clear()
                }
                if (owns(operation)) publish({ snapshot: stored, notice: kind === 'refresh' ? 'catalog.updated' : 'catalog.cleared' })
            } catch (reason) {
                if (owns(operation)) publish({ failure: catalogFailure(reason) })
            } finally {
                const accepted = owns(operation)
                const released = writeFence === operation
                if (released) writeFence = undefined
                const finished = active === operation
                if (finished) active = undefined
                if (current(operation.lifecycle) && (finished || released)) {
                    publish({ busy: active !== undefined || writeFence !== undefined })
                    // A retired write may still have persisted. Its result is
                    // never adopted; a single fresh read recovers Worker truth.
                    if (released && (!accepted || pendingRead)) read()
                }
            }
        }
        return {
            current,
            activate(): () => void {
                const captured = {}
                lifecycle = captured
                active = undefined
                writeFence = undefined
                pendingRead = false
                readFailure = false
                view = { lifecycle, snapshot: undefined, loaded: false, busy: false, notice: undefined, failure: undefined }
                setState(view)
                read()
                return () => {
                    if (lifecycle !== captured) return
                    lifecycle = undefined
                    readSequence += 1
                    invalidate(false)
                    writeFence = undefined
                    pendingRead = false
                    view = undefined
                }
            },
            invalidate,
            reload(): void {
                // Close read eligibility before abort can synchronously reenter.
                publish({ loaded: false })
                invalidate()
                read()
            },
            refresh: () => run('refresh'),
            clear: () => run('clear'),
        }
    }, [client])
    useLayoutEffect(() => catalog.activate(), [catalog])
    useLayoutEffect(() => { catalog.invalidate() }, [catalog, scope?.owner])
    // Stable invalidation/read commands keep cache-source replacement from
    // resubscribing the independent Settings reader in App.
    const catalogRef = useRef(catalog)
    catalogRef.current = catalog
    const invalidate = useCallback(() => catalogRef.current.invalidate(), [])
    const reload = useCallback(() => catalogRef.current.reload(), [])
    const view = state && catalog.current(state.lifecycle) ? state : undefined
    return {
        snapshot: view?.snapshot, loaded: view?.loaded ?? false, busy: view?.busy ?? false, notice: view?.notice, failure: view?.failure,
        refresh: catalog.refresh, clear: catalog.clear, invalidate, reload,
    }
}
