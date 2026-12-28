import type { Tokens } from 'marked'
import { useLayoutEffect, useMemo, type CSSProperties, type ReactNode } from 'react'
import { EnhancedToken } from './EnhancedToken'
import type { MarkdownToken } from './lex-markdown'
import type { MathToken } from './math-tokens'
import { codeLanguage, MAX_CODE_LENGTH, MAX_ENHANCED_BLOCKS, MAX_MATH_LENGTH } from './renderers/renderer-api'
import { safeHref } from './safe-url'
import { inlineSpeechAnchors } from './inline-speech-anchors'
import { InlineSpeechButton } from '../translation/InlineSpeechButton'
import type { InlineSpeechControls } from '../translation/inline-speech-controls'

import type { MarkdownViewProps } from './markdown-view-props'

/** Safe token display shared by independently owned lexers. No HTML strings. */
export default function MarkdownTokensView({ tokens, text, enhance = true, controls, wordHover = false }: MarkdownViewProps & { tokens: readonly MarkdownToken[] }) {
    const inline = useMemo(() => controls ? inlineSpeechAnchors(tokens, text, controls.document) : undefined, [tokens, text, controls?.document])
    useLayoutEffect(() => { if (controls && !inline) controls.onUnavailable?.() }, [inline, controls])
    return <div className="ai-markdown" data-ai-result-text="">{renderTokens(tokens, { enhance, remaining: MAX_ENHANCED_BLOCKS, inline, controls, wordHover })}</div>
}

interface RenderContext {
    wordHover?: boolean
    enhance: boolean
    remaining: number
    inline?: ReturnType<typeof inlineSpeechAnchors> | undefined
    controls?: InlineSpeechControls | undefined
}

function canEnhance(context: RenderContext, length: number, limit: number): boolean {
    if (!context.enhance || context.remaining <= 0 || length > limit) return false
    context.remaining -= 1
    return true
}

const warned = new Set<string>()

function noteUnknown(type: string): void {
    if (warned.has(type)) return
    warned.add(type)
    if (import.meta.env?.DEV) console.debug(`[limid] Markdown token "${type}" is not in the allow list; rendered as text.`)
}

/** Exported for tests and for future renderer chunks; production callers use the component. */
export function renderMarkdownTokens(tokens: readonly MarkdownToken[] | undefined): ReactNode[] {
    return renderTokens(tokens, { enhance: false, remaining: 0 })
}

function renderTokens(tokens: readonly MarkdownToken[] | undefined, context: RenderContext): ReactNode[] {
    if (!tokens) return []
    return tokens.map((token, index) => renderToken(token, index, context))
}

const ALIGNMENTS: Record<string, CSSProperties['textAlign']> = { left: 'left', center: 'center', right: 'right' }

function cellStyle(align: string | null): CSSProperties | undefined {
    const textAlign = align ? ALIGNMENTS[align] : undefined
    return textAlign ? { textAlign } : undefined
}

function renderToken(token: MarkdownToken, key: number, context: RenderContext): ReactNode {
    switch (token.type) {
        case 'space':
        case 'def':
            return null
        case 'heading': {
            const heading = token as Tokens.Heading
            const depth = Math.min(Math.max(heading.depth, 1), 6)
            return (
                <div key={key} role="heading" aria-level={depth} className="ai-markdown__heading" data-depth={depth}>
                    {renderTokens(heading.tokens, context)}
                </div>
            )
        }
        case 'paragraph': {
            const anchor = context.inline?.get(token)
            return <p key={key}>{renderTokens((token as Tokens.Paragraph).tokens, context)}{anchor && context.controls ? <InlineSpeechButton anchor={anchor} controls={context.controls} /> : null}</p>
        }
        case 'text': {
            const text = token as Tokens.Text
            return text.tokens ? <span key={key}>{renderTokens(text.tokens, context)}</span> : context.wordHover ? <span key={key} data-ai-word-text="">{text.text}</span> : text.text
        }
        case 'code': {
            const code = token as Tokens.Code
            const lang = code.lang?.trim().split(/\s+/)[0]
            const highlight = codeLanguage(lang) && canEnhance(context, code.text.length, MAX_CODE_LENGTH)
            return (
                <pre key={key}>
                    {highlight ? <EnhancedToken kind="code" text={code.text} raw={code.text} {...(lang ? { language: lang } : {})} /> : <code {...(lang ? { 'data-lang': lang } : {})}>{code.text}</code>}
                </pre>
            )
        }
        case 'math-inline':
        case 'math-block': {
            const math = token as MathToken
            return canEnhance(context, math.text.length, MAX_MATH_LENGTH)
                ? <EnhancedToken key={key} kind="math" text={math.text} raw={math.raw} display={math.display} />
                : math.raw
        }
        case 'blockquote':
            return <blockquote key={key}>{renderTokens((token as Tokens.Blockquote).tokens, context)}</blockquote>
        case 'list': {
            const list = token as Tokens.List
            const items = list.items.map((item, index) => renderListItem(item, index, context))
            return list.ordered ? (
                <ol key={key} {...(typeof list.start === 'number' && list.start !== 1 ? { start: list.start } : {})}>
                    {items}
                </ol>
            ) : (
                <ul key={key}>{items}</ul>
            )
        }
        case 'list_item':
            return renderListItem(token as Tokens.ListItem, key, context)
        case 'checkbox':
            return <input key={key} type="checkbox" checked={(token as Tokens.Checkbox).checked} disabled readOnly />
        case 'table': {
            const table = token as Tokens.Table
            return (
                <table key={key}>
                    <thead>
                        <tr>
                            {table.header.map((cell, index) => (
                                <th key={index} style={cellStyle(cell.align)}>{renderTokens(cell.tokens, context)}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {table.rows.map((row, rowIndex) => (
                            <tr key={rowIndex}>
                                {row.map((cell, cellIndex) => (
                                    <td key={cellIndex} style={cellStyle(cell.align)}>{renderTokens(cell.tokens, context)}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )
        }
        case 'hr':
            return <hr key={key} />
        case 'html':
            return (token as Tokens.HTML).raw
        case 'escape':
            return (token as Tokens.Escape).text
        case 'strong':
            return <strong key={key}>{renderTokens((token as Tokens.Strong).tokens, context)}</strong>
        case 'em':
            return <em key={key}>{renderTokens((token as Tokens.Em).tokens, context)}</em>
        case 'del':
            return <del key={key}>{renderTokens((token as Tokens.Del).tokens, context)}</del>
        case 'codespan':
            return <code key={key}>{(token as Tokens.Codespan).text}</code>
        case 'br':
            return <br key={key} />
        case 'link': {
            const link = token as Tokens.Link
            const href = safeHref(link.href)
            const children = link.tokens?.length ? renderTokens(link.tokens, { ...context, wordHover: false }) : link.text
            if (!href) return <span key={key}>{children}</span>
            return (
                <a key={key} href={href} target="_blank" rel="noopener noreferrer" {...(link.title ? { title: link.title } : {})}>
                    {children}
                </a>
            )
        }
        case 'image': {
            // Never <img>: an image request would leak reading activity to arbitrary hosts.
            const image = token as Tokens.Image
            const href = safeHref(image.href)
            const label = image.text || image.href
            if (!href) return <span key={key}>{label}</span>
            return (
                <a key={key} href={href} target="_blank" rel="noopener noreferrer" {...(image.title ? { title: image.title } : {})}>
                    {label}
                </a>
            )
        }
        default:
            noteUnknown(token.type)
            return token.raw
    }
}

function renderListItem(item: Tokens.ListItem, key: number, context: RenderContext): ReactNode {
    return (
        <li key={key} {...(item.task ? { className: 'ai-markdown__task' } : {})}>
            {renderTokens(item.tokens, context)}
        </li>
    )
}
