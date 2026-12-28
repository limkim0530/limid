import type { Locale } from '@limid/contracts'
import { createContext, createElement, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { createTranslator, type Catalog, type CatalogSet, type Translator } from './translator'

/**
 * React binding. The context only carries the resolved locale; each component
 * asks for the catalog it needs, so bundles contain exactly the catalogs their
 * components import.
 */
const LocaleContext = createContext<Locale>('en')

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
    return createElement(LocaleContext.Provider, { value: locale }, children)
}

export function useLocale(): Locale {
    return useContext(LocaleContext)
}

/** A translator for `catalog` in the context locale, or in an explicit one (the provider's own component). */
export function useMessages<T extends Catalog>(catalog: CatalogSet<T>, locale?: Locale): Translator<T> {
    const contextLocale = useContext(LocaleContext)
    const resolved = locale ?? contextLocale
    return useMemo(() => createTranslator(resolved, catalog), [resolved, catalog])
}

/** `<html lang>` and the document title follow the interface language. */
export function useDocumentLocale(locale: Locale, title: string): void {
    useEffect(() => {
        document.documentElement.lang = locale
        document.title = title
    }, [locale, title])
}
