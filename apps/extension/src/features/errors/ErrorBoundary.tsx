import { Component, type ErrorInfo, type ReactNode } from 'react'
import { readUiLanguage, resolveLocale } from '../../i18n/locale'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'

export interface ErrorBoundaryProps {
    children: ReactNode
    /** Rendered instead of the children once one of them throws; `reset` renders the children again. */
    fallback: (reset: () => void) => ReactNode
    /** Told once a child has thrown, to report it and to stop relying on the children. */
    onError?: (error: unknown) => void
}

/**
 * Shared render-error boundary. It shows the fallback; `onError` records what
 * happened.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean }> {
    override state = { failed: false }

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true }
    }

    override componentDidCatch(error: unknown, info: ErrorInfo): void {
        if (import.meta.env.DEV) console.error('[error-boundary]', error, info.componentStack)
        this.props.onError?.(error)
    }

    private readonly reset = (): void => this.setState({ failed: false })

    override render(): ReactNode {
        return this.state.failed ? this.props.fallback(this.reset) : this.props.children
    }
}

/** Extension-page fallback. The page's own locale provider may be what failed, so the copy follows the browser language. */
export function PageErrorFallback({ reload = () => location.reload() }: { reload?: () => void }) {
    const t = useMessages(commonMessages, resolveLocale('auto', readUiLanguage()))
    return (
        <div className="inset stack error-fallback" role="alert">
            <p>{t.t('boundary.page')}</p>
            <div className="row"><button type="button" onClick={reload}>{t.t('boundary.reload')}</button></div>
        </div>
    )
}

/** Options and Side Panel root: the page with a reload fallback. */
export function PageBoundary({ children, onError }: { children: ReactNode; onError: (error: unknown) => void }) {
    return <ErrorBoundary fallback={() => <PageErrorFallback />} onError={onError}>{children}</ErrorBoundary>
}
