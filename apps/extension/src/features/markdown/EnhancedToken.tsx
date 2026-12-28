import { useLayoutEffect, useRef } from 'react'
import { loadCodeRenderer, loadMathRenderer } from './renderers/load-renderer'

interface EnhancedTokenProps {
    text: string
    raw: string
    kind: 'math' | 'code'
    display?: boolean
    language?: string
}

/** React owns the empty host; the renderer owns its children and never receives the raw result container. */
export function EnhancedToken({ text, raw, kind, display = false, language }: EnhancedTokenProps) {
    const host = useRef<HTMLElement | null>(null)
    useLayoutEffect(() => {
        const element = host.current
        if (!element) return
        let disposed = false
        element.textContent = raw
        element.removeAttribute('data-enhanced')
        const enhance = async (): Promise<void> => {
            try {
                if (kind === 'math') {
                    const renderer = await loadMathRenderer()
                    if (!disposed && renderer.render(element, text, display)) element.setAttribute('data-enhanced', kind)
                } else if (language) {
                    const renderer = await loadCodeRenderer()
                    if (!disposed && renderer.render(element, text, language)) element.setAttribute('data-enhanced', kind)
                }
            } catch {
                // Keep the raw source readable and let the next mount try loading again.
                if (!disposed) element.textContent = raw
            }
        }
        void enhance()
        return () => { disposed = true }
    }, [text, raw, kind, display, language])

    if (kind === 'code') return <code ref={host} {...(language ? { 'data-lang': language } : {})} />
    return <span ref={host} className={display ? 'ai-math ai-math--display' : 'ai-math'} />
}
