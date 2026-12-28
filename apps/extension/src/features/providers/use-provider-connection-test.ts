import type { ProviderSettings, PublicError } from '@limid/contracts'
import { providerSettingsSchema } from '@limid/contracts'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionTestClient, TranslationStreamHandle } from '../../platform/chrome/runtime/translation-port-client'

interface ProviderConnectionTestOptions {
    client: ConnectionTestClient
    /** The provider as filled in, saved or not, with only the tested model. */
    getTarget(): ProviderSettings | undefined
    canStart?(): boolean
}

type ConnectionTestState = { status: 'testing' | 'completed' | 'stopped' | 'invalid' } | { status: 'failed'; error: PublicError }

/** One probe for the provider on screen; any edit or new target retires it and its result. */
export function useProviderConnectionTest(options: ProviderConnectionTestOptions) {
    const { client } = options
    const latest = useRef(options)
    latest.current = options
    const [state, setState] = useState<ConnectionTestState>()
    const active = useRef<{ handle?: TranslationStreamHandle } | undefined>(undefined)
    const retire = useCallback((): boolean => {
        const attempt = active.current
        active.current = undefined
        attempt?.handle?.cancel()
        return attempt !== undefined
    }, [])
    const invalidate = useCallback(() => {
        retire()
        setState(undefined)
    }, [retire])
    useLayoutEffect(() => {
        setState(undefined)
        return () => { retire(); client.dispose() }
    }, [client, retire])

    const run = (): void => {
        const target = latest.current.getTarget()
        if (!target || active.current || latest.current.canStart?.() === false) return
        const parsed = providerSettingsSchema.safeParse(target)
        if (!parsed.success) { setState({ status: 'invalid' }); return }
        const attempt: { handle?: TranslationStreamHandle } = {}
        const settle = (next: ConnectionTestState): void => {
            if (active.current !== attempt) return
            active.current = undefined
            setState(next)
        }
        active.current = attempt
        setState({ status: 'testing' })
        attempt.handle = client.test(parsed.data, {
            onDelta: () => undefined,
            onCompleted: () => settle({ status: 'completed' }),
            onFailed: error => settle({ status: 'failed', error }),
            onCancelled: () => settle({ status: 'stopped' }),
        })
    }
    const stop = (): boolean => {
        if (!retire()) return false
        setState({ status: 'stopped' })
        return true
    }
    return { state, busy: state?.status === 'testing', run, stop, invalidate }
}
