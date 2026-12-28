import type { PublicError } from '@limid/contracts'
import { providerModelsDraftSchema, providerModelsResultSchema, type ProviderModelsDraft, type ProviderModelsResult } from '@limid/contracts/provider-models'
import { normalizeBaseUrl } from '@limid/provider-clients/shared'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProviderModelsClient } from '../../platform/chrome/runtime/provider-models-client'
import { RequestError } from '../../platform/chrome/runtime/request-error'

export interface ProviderModelsScope { providerId: string; connection: ProviderModelsDraft }
interface DiscoverySettingsOwner { current(): boolean; busy(): boolean }
export type ProviderModelsPhase = 'loading' | 'success' | 'failed' | 'cancelled'
interface DiscoveryView {
    lifecycle: object; sequence: number; scope: ProviderModelsScope; phase: ProviderModelsPhase
    result?: ProviderModelsResult; error?: PublicError
}
export interface UseProviderModelsOptions {
    client: ProviderModelsClient
    owner: DiscoverySettingsOwner
    /** App keeps this reference current synchronously, before each draft/selection state update. */
    getScope(): ProviderModelsScope | undefined
    canStart?(): boolean
}

function sameScope(a: ProviderModelsScope | undefined, b: ProviderModelsScope): boolean {
    return a?.providerId === b.providerId && a.connection.protocol === b.connection.protocol && a.connection.dialect === b.connection.dialect
        && a.connection.baseUrl === b.connection.baseUrl && a.connection.apiKey === b.connection.apiKey
}

function discoveryFailure(error: unknown): PublicError {
    if (error instanceof RequestError) return error.error
    return { code: 'UNKNOWN', message: 'Could not get model IDs. You can try again or enter one manually.', retryable: true, reason: 'models-discovery-failed' }
}

/** Independent layout life and operation generation; no Settings mutation or persistence. */
export function useProviderModels(options: UseProviderModelsOptions) {
    const latest = useRef(options)
    latest.current = options
    const source = useMemo(() => ({ client: options.client, owner: options.owner }), [options.client, options.owner])
    const sourceRef = useRef(source)
    sourceRef.current = source
    const [state, setState] = useState<DiscoveryView>()
    const discovery = useMemo(() => {
        let lifecycle: object | undefined
        let sequence = 0
        let view: DiscoveryView | undefined
        let active: { view: DiscoveryView; controller: AbortController } | undefined
        const current = (): boolean => lifecycle !== undefined && sourceRef.current === source && source.owner.current() && !source.owner.busy()
        const matches = (candidate: DiscoveryView): boolean => current() && candidate.lifecycle === lifecycle && candidate.sequence === sequence
            && sameScope(latest.current.getScope(), candidate.scope)
        const publish = (next: DiscoveryView | undefined): void => { view = next; setState(next) }
        const invalidate = (render = true): void => {
            sequence += 1
            const previous = active
            active = undefined
            view = undefined
            if (render) setState(undefined)
            // Abort may synchronously invoke the client; ownership is already retired.
            previous?.controller.abort()
        }
        const capture = (scope: ProviderModelsScope, phase: ProviderModelsPhase): DiscoveryView | undefined => {
            if (!lifecycle || !current()) return undefined
            return { lifecycle, sequence, scope: { providerId: scope.providerId, connection: { ...scope.connection } }, phase }
        }
        const start = async (): Promise<void> => {
            const scope = latest.current.getScope()
            if (!scope || !current() || latest.current.canStart?.() === false || (active && matches(active.view))) return
            invalidate()
            const captured = capture(scope, 'loading')
            if (!captured) return
            const parsed = providerModelsDraftSchema.safeParse(scope.connection)
            try {
                if (!parsed.success) throw new Error('Invalid model connection')
                normalizeBaseUrl(parsed.data.baseUrl)
            } catch {
                publish({ ...captured, phase: 'failed', error: { code: 'CONFIG_INVALID', message: 'Check the current provider connection before discovering models.', retryable: false, reason: 'models-request-invalid' } })
                return
            }
            const attempt = { view: captured, controller: new AbortController() }
            active = attempt
            publish(captured)
            try {
                const result = await source.client.discover(parsed.data, { signal: attempt.controller.signal })
                if (active !== attempt || !matches(captured)) return
                const verified = providerModelsResultSchema.safeParse(result)
                if (!verified.success) throw new RequestError({ code: 'CONFIG_INVALID', message: 'The model list response is invalid.', retryable: true, reason: 'models-response-invalid' })
                publish({ ...captured, phase: 'success', result: verified.data })
            } catch (error) {
                if (active === attempt && matches(captured)) publish({ ...captured, phase: 'failed', error: discoveryFailure(error) })
            } finally {
                if (active === attempt) active = undefined
            }
        }
        return {
            matches,
            activate(): () => void {
                const captured = {}
                lifecycle = captured
                invalidate()
                return () => { if (lifecycle === captured) { lifecycle = undefined; invalidate(false) } }
            },
            invalidate: () => invalidate(),
            syncScope(): void { if (view && !matches(view)) invalidate() },
            start,
            current: (): boolean => view !== undefined && matches(view),
            result: (): ProviderModelsResult | undefined => view?.phase === 'success' && matches(view) ? view.result : undefined,
            cancel(): void {
                if (!view || !matches(view) || view.phase !== 'loading') return
                const scope = view.scope
                invalidate()
                publish(capture(scope, 'cancelled'))
            },
        }
    }, [source])
    useLayoutEffect(() => discovery.activate(), [discovery])
    const view = state && discovery.matches(state) ? state : undefined
    return { ...discovery, phase: view?.phase, resultView: view?.result, error: view?.error, generation: view?.sequence, busy: view?.phase === 'loading' }
}
