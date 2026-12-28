// @ts-check
/**
 * Automated UI style gate: ensures extension stylesheets consume design tokens
 * from apps/extension/src/ui/tokens.css rather than hardcoding radii, spacing
 * gaps, font sizes, shadows, or transition durations.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export const STYLE_GUIDE_PATH = 'apps/extension/src/ui/STYLE-GUIDE.md'

export const EXEMPT_FILES = new Set([
    'apps/extension/src/ui/palette.css',
    'apps/extension/src/ui/tokens.css',
    'apps/extension/src/features/selection/trigger.css',
])

const SURFACE_CSS_PATH = 'apps/extension/src/features/translation/surface.css'
const SCAN_ROOTS = ['apps/extension/src', 'apps/extension/entrypoints']

const ALLOW_START = /^\/\*\s*ui-style-allow(?=$|[:\s*])/i
const ALLOW_VALID = /^\/\*\s*ui-style-allow\s*:\s*\S[\s\S]*\*\/$/i

const CORE_TOKEN_RE = /^--ui-(?:radius|space|text|weight|shadow|motion)-[a-z0-9-]+$/
const GLASS_TOKEN_RE = /^--ui-(?:glass-[a-z0-9-]+|ambient-bg)$/

const RADIUS_PROP_RE = /^(?:border-radius|border-(?:top|bottom)-(?:left|right)-radius)$/
const RADIUS_TOKEN_RE = /^(?:var\(--ui-radius-[a-z0-9-]+\)|0|50%|inherit)$/
const SHADOW_VALUE_RE = /^(?:var\(--ui-shadow-[a-z0-9-]+\)|none|inherit)$/
const GAP_PROP_RE = /^(?:gap|row-gap|column-gap)$/
const GAP_TOKEN_RE = /^(?:var\(--ui-space-[a-z0-9-]+\)|0|var\(--reading-tools-gap\))$/
const FONT_SIZE_VALUE_RE = /^(?:var\(--ui-text-[a-z0-9-]+\)|inherit|(?:\d+(?:\.\d+)?|\.\d+)em)$/i
const TIME_LITERAL_RE = /(?:^|[\s,(])(?:\d+(?:\.\d+)?|\.\d+)m?s(?=$|[\s,)])/i
const VAR_CALL_RE = /var\(\s*(--[a-z0-9-]+)/gi

/**
 * @typedef {{ file: string; line: number; property: string; message: string }} StyleViolation
 */

/** @param {string} path */
function normalizePath(path) {
    return path.replace(/\\/g, '/')
}

/** @param {string} dir @returns {string[]} */
function listCssFiles(dir) {
    if (!existsSync(dir)) return []
    const stats = statSync(dir)
    if (stats.isFile()) return dir.endsWith('.css') ? [dir] : []
    /** @type {string[]} */
    const out = []
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules') continue
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) out.push(...listCssFiles(full))
        else if (entry.endsWith('.css')) out.push(full)
    }
    return out
}

/**
 * Find the index of the first top-level colon in a declaration string.
 * @param {string} text
 */
function findDeclarationColon(text) {
    let paren = 0
    let quote = ''
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i]
        if (quote) {
            if (ch === '\\') { i += 1; continue }
            if (ch === quote) quote = ''
            continue
        }
        if (ch === '\'' || ch === '"') { quote = ch; continue }
        if (ch === '(') { paren += 1; continue }
        if (ch === ')') { paren = Math.max(0, paren - 1); continue }
        if (ch === ':' && paren === 0) return i
    }
    return -1
}

/**
 * Split a CSS value on top-level whitespace (ignoring spaces inside parens).
 * @param {string} value
 * @returns {string[]}
 */
function splitValueTokens(value) {
    /** @type {string[]} */
    const tokens = []
    let current = ''
    let paren = 0
    for (const ch of value) {
        if (ch === '(') { paren += 1; current += ch; continue }
        if (ch === ')') { paren = Math.max(0, paren - 1); current += ch; continue }
        if (/\s/.test(ch) && paren === 0) {
            if (current) { tokens.push(current); current = '' }
            continue
        }
        current += ch
    }
    if (current) tokens.push(current)
    return tokens
}

/**
 * Check a single CSS file's contents against UI style token rules.
 * @param {string} source
 * @param {string} relativePath
 * @returns {StyleViolation[]}
 */
export function checkCssSource(source, relativePath) {
    const file = normalizePath(relativePath)
    if (EXEMPT_FILES.has(file)) return []

    const lines = source.split(/\r?\n/)
    /** @type {Set<number>} */
    const allowLines = new Set()
    /** @type {Set<number>} */
    const standaloneAllowLines = new Set()
    /** @type {StyleViolation[]} */
    const violations = []
    /** @type {Array<{ raw: string; startLine: number; endLine: number }>} */
    const declarations = []

    let line = 1
    let braceDepth = 0
    let parenDepth = 0
    let quote = ''
    let buf = ''
    let bufStartLine = 0

    const flushDeclaration = () => {
        const trimmed = buf.trim()
        if (braceDepth > 0 && trimmed && bufStartLine > 0) {
            declarations.push({ raw: trimmed, startLine: bufStartLine, endLine: line })
        }
        buf = ''
        bufStartLine = 0
    }

    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i]
        const next = source[i + 1]

        if (quote) {
            if (ch === '\\' && next !== undefined) {
                buf += ch + next
                if (next === '\n') line += 1
                i += 1
                continue
            }
            if (ch === quote) quote = ''
            if (ch === '\n') line += 1
            buf += ch
            continue
        }

        if (ch === '/' && next === '*') {
            const commentStart = i
            const commentStartLine = line
            i += 2
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
                if (source[i] === '\n') line += 1
                i += 1
            }
            const commentEnd = i < source.length ? i + 2 : source.length
            const commentEndLine = line
            const commentText = source.slice(commentStart, commentEnd)
            i = commentEnd - 1

            if (ALLOW_START.test(commentText)) {
                if (ALLOW_VALID.test(commentText)) {
                    for (let l = commentStartLine; l <= commentEndLine; l += 1) allowLines.add(l)
                    const startLineText = lines[commentStartLine - 1] ?? ''
                    const endLineText = lines[commentEndLine - 1] ?? ''
                    if (commentStartLine === commentEndLine) {
                        if (startLineText.replace(commentText, '').trim() === '') standaloneAllowLines.add(commentEndLine)
                    } else if (endLineText.replace(/[\s\S]*?\*\//, '').trim() === '') {
                        standaloneAllowLines.add(commentEndLine)
                    }
                } else {
                    violations.push({
                        file,
                        line: commentStartLine,
                        property: 'ui-style-allow',
                        message: `ui-style-allow comment must explain why after ":" (e.g. /* ui-style-allow: crop dimming backdrop */). See ${STYLE_GUIDE_PATH}.`,
                    })
                }
            }
            if (buf.length > 0 && !/\s$/.test(buf)) buf += ' '
            continue
        }

        if (ch === '\'' || ch === '"') {
            if (bufStartLine === 0) bufStartLine = line
            quote = ch
            buf += ch
            continue
        }

        if (ch === '(') {
            if (bufStartLine === 0) bufStartLine = line
            parenDepth += 1
            buf += ch
            continue
        }
        if (ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1)
            buf += ch
            continue
        }

        if (parenDepth === 0) {
            if (ch === '{') {
                buf = ''
                bufStartLine = 0
                braceDepth += 1
                continue
            }
            if (ch === ';') {
                flushDeclaration()
                continue
            }
            if (ch === '}') {
                flushDeclaration()
                braceDepth = Math.max(0, braceDepth - 1)
                continue
            }
        }

        if (ch === '\n') line += 1
        if (bufStartLine === 0 && !/\s/.test(ch)) bufStartLine = line
        if (bufStartLine > 0) buf += ch
    }

    for (const decl of declarations) {
        const colon = findDeclarationColon(decl.raw)
        if (colon <= 0) continue
        const property = decl.raw.slice(0, colon).trim().toLowerCase()
        if (!/^(?:--[a-z0-9-]+|[a-z][a-z0-9-]*)$/.test(property)) continue
        const rawValue = decl.raw.slice(colon + 1).trim()
        if (!rawValue) continue
        const value = rawValue.replace(/\s*!important\s*$/i, '').trim()
        const exempted = allowLines.has(decl.startLine) || allowLines.has(decl.endLine) || standaloneAllowLines.has(decl.startLine - 1)
        if (exempted) continue

        if (CORE_TOKEN_RE.test(property)) {
            violations.push({
                file,
                line: decl.startLine,
                property,
                message: `cannot redefine shared design token "${property}" outside apps/extension/src/ui/tokens.css. See ${STYLE_GUIDE_PATH}.`,
            })
            continue
        }

        if (GLASS_TOKEN_RE.test(property) && file !== SURFACE_CSS_PATH) {
            violations.push({
                file,
                line: decl.startLine,
                property,
                message: `cannot redefine glass/ambient token "${property}" outside apps/extension/src/ui/tokens.css or ${SURFACE_CSS_PATH}. See ${STYLE_GUIDE_PATH}.`,
            })
            continue
        }

        if (RADIUS_PROP_RE.test(property)) {
            const tokens = splitValueTokens(value)
            if (tokens.length === 0 || tokens.some((token) => !RADIUS_TOKEN_RE.test(token))) {
                violations.push({
                    file,
                    line: decl.startLine,
                    property,
                    message: `"${property}: ${value}" must use var(--ui-radius-*), 0, 50%, or inherit. See ${STYLE_GUIDE_PATH}.`,
                })
            }
            continue
        }

        if (property === 'box-shadow') {
            if (!SHADOW_VALUE_RE.test(value)) {
                violations.push({
                    file,
                    line: decl.startLine,
                    property,
                    message: `"box-shadow: ${value}" must use var(--ui-shadow-*), none, or an explicit /* ui-style-allow: <reason> */ comment. See ${STYLE_GUIDE_PATH}.`,
                })
            }
            continue
        }

        if (GAP_PROP_RE.test(property)) {
            const tokens = splitValueTokens(value)
            if (tokens.length === 0 || tokens.some((token) => !GAP_TOKEN_RE.test(token))) {
                violations.push({
                    file,
                    line: decl.startLine,
                    property,
                    message: `"${property}: ${value}" must use var(--ui-space-*), 0, or var(--reading-tools-gap). See ${STYLE_GUIDE_PATH}.`,
                })
            }
            continue
        }

        if (property === 'font-size') {
            if (!FONT_SIZE_VALUE_RE.test(value)) {
                violations.push({
                    file,
                    line: decl.startLine,
                    property,
                    message: `"font-size: ${value}" must use var(--ui-text-*), inherit, or a relative em value. See ${STYLE_GUIDE_PATH}.`,
                })
            }
            continue
        }

        if (property === 'transition' || property === 'transition-duration') {
            if (/^(?:none|inherit)$/i.test(value)) continue
            const hasTimeLiteral = TIME_LITERAL_RE.test(value)
            const invalidMotionVar = [...value.matchAll(VAR_CALL_RE)]
                .map((match) => match[1] ?? '')
                .some((name) => !name.startsWith('--ui-motion-') && name !== '--btn-transition')
            if (hasTimeLiteral || invalidMotionVar) {
                violations.push({
                    file,
                    line: decl.startLine,
                    property,
                    message: `"${property}: ${value}" must use var(--ui-motion-*), var(--btn-transition), or none instead of literal durations. See ${STYLE_GUIDE_PATH}.`,
                })
            }
        }
    }

    return violations
}

/**
 * Scan all extension stylesheets under `rootDir`.
 * @param {string} [rootDir]
 * @returns {StyleViolation[]}
 */
export function checkUiStyles(rootDir = process.cwd()) {
    /** @type {StyleViolation[]} */
    const violations = []
    for (const rootPath of SCAN_ROOTS) {
        for (const fullPath of listCssFiles(join(rootDir, rootPath))) {
            const rel = normalizePath(relative(rootDir, fullPath))
            violations.push(...checkCssSource(readFileSync(fullPath, 'utf8'), rel))
        }
    }
    return violations
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const violations = checkUiStyles(process.cwd())
    for (const v of violations) {
        console.error(`[ui-style] ${v.file}:${v.line} ${v.message}`)
    }
    if (violations.length > 0) {
        console.error(`\nUI style check failed with ${violations.length} violation(s).`)
        process.exit(1)
    }
    console.log('UI style tokens OK.')
}
