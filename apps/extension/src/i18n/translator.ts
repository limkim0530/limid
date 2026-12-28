import type { Locale } from '@limid/contracts'

/**
 * Minimal message formatting: `{name}` placeholders, plural messages chosen
 * with `Intl.PluralRules`, and a rich variant that splices arbitrary nodes
 * (React elements) into the template. No HTML, no library: the Content Kernel
 * and the Service Worker share this file.
 */
export interface PluralMessage {
    readonly zero?: string
    readonly one?: string
    readonly two?: string
    readonly few?: string
    readonly many?: string
    readonly other: string
}

export type Message = string | PluralMessage
export type Catalog = Readonly<Record<string, Message>>

/** The translated shape of a catalog: every key of `en`, plurals stay plurals. */
type LocalizedMessage<V> = V extends string ? string : PluralMessage
export type Messages<T extends Catalog> = { readonly [K in keyof T]: LocalizedMessage<T[K]> }

export type CatalogSet<T extends Catalog> = { readonly en: T } & Readonly<Record<Exclude<Locale, 'en'>, Messages<T>>>

export type Params = Readonly<Record<string, string | number>>

export interface Translator<T extends Catalog> {
    readonly locale: Locale
    /** True when the catalog defines `key`; lets callers build keys from sub-codes and fall back safely. */
    has(key: string): key is keyof T & string
    /** Formats a message; plural messages pick their branch from `params.count`. */
    t(key: keyof T & string, params?: Params): string
    /** Like `t`, but placeholders may be replaced by arbitrary nodes; returns the interleaved pieces. */
    rich<N>(key: keyof T & string, params: Readonly<Record<string, N | string | number>>): (string | N)[]
}

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g

export function formatMessage(template: string, params?: Params): string {
    if (!params) return template
    return template.replace(PLACEHOLDER, (match, name: string) => {
        const value = params[name]
        return value === undefined ? match : String(value)
    })
}

/** Split a template into literal text and placeholder names, in order. */
export function tokenizeMessage(template: string): { literal?: string; placeholder?: string }[] {
    const pieces: { literal?: string; placeholder?: string }[] = []
    let last = 0
    for (const match of template.matchAll(PLACEHOLDER)) {
        const index = match.index
        if (index > last) pieces.push({ literal: template.slice(last, index) })
        pieces.push({ placeholder: match[1] ?? '' })
        last = index + match[0].length
    }
    if (last < template.length) pieces.push({ literal: template.slice(last) })
    return pieces
}

const pluralRules = new Map<Locale, Intl.PluralRules>()

function selectPlural(locale: Locale, message: PluralMessage, count: number): string {
    let rules = pluralRules.get(locale)
    if (!rules) {
        rules = new Intl.PluralRules(locale)
        pluralRules.set(locale, rules)
    }
    const category = rules.select(count)
    return message[category] ?? message.other
}

function resolveTemplate<T extends Catalog>(locale: Locale, catalog: CatalogSet<T>, key: keyof T & string, params: Params | undefined): string {
    const message: Message | undefined = catalog[locale][key] ?? catalog.en[key]
    if (message === undefined) return key
    if (typeof message === 'string') return message
    const count = params?.count
    return selectPlural(locale, message, typeof count === 'number' ? count : Number(count ?? 0))
}

export function createTranslator<T extends Catalog>(locale: Locale, catalog: CatalogSet<T>): Translator<T> {
    return {
        locale,
        has(key): key is keyof T & string {
            return Object.prototype.hasOwnProperty.call(catalog.en, key)
        },
        t(key, params) {
            return formatMessage(resolveTemplate(locale, catalog, key, params), params)
        },
        rich(key, params) {
            const scalars: Record<string, string | number> = {}
            for (const [name, value] of Object.entries(params)) {
                if (typeof value === 'string' || typeof value === 'number') scalars[name] = value
            }
            const template = resolveTemplate(locale, catalog, key, scalars)
            return tokenizeMessage(template).map((piece) => {
                if (piece.placeholder === undefined) return piece.literal ?? ''
                const value = params[piece.placeholder]
                if (value === undefined) return `{${piece.placeholder}}`
                return typeof value === 'number' ? String(value) : value
            })
        },
    }
}
