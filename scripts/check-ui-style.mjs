// @ts-check
/**
 * Automated UI style gate: ensures extension stylesheets consume design tokens
 * from apps/extension/src/ui/tokens.css rather than hardcoding radii, spacing
 * gaps, font sizes, shadows, or transition durations. Outside src/ui, buttons
 * also keep the shared sizes and colors: a feature picks them with a class.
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
const SHARED_UI_ROOT = 'apps/extension/src/ui/'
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
const BUTTON_SIZE_PROP_RE = /^(?:(?:min-)?(?:height|block-size)|font-size|font)$/
const BUTTON_LOOK_PROP_RE = /^(?:color|background|background-color)$/
const BUTTON_COLOR_TOKEN_RE = /^--ai-(?:link|soft|danger)-(?:hover|active)$/
const BUTTON_TAG_RE = /<(?:button|SaveButton|SpeakButton)(?=[\s>])/g

/**
 * @typedef {{ file: string; line: number; property: string; message: string }} StyleViolation
 */

/** @param {string} path */
function normalizePath(path) {
    return path.replace(/\\/g, '/')
}

/** @param {string} dir @param {string} extension @returns {string[]} */
function listFiles(dir, extension) {
    if (!existsSync(dir)) return []
    const stats = statSync(dir)
    if (stats.isFile()) return dir.endsWith(extension) ? [dir] : []
    /** @type {string[]} */
    const out = []
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules') continue
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) out.push(...listFiles(full, extension))
        else if (entry.endsWith(extension)) out.push(full)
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
 * Split a selector at top-level characters, ignoring everything inside parens and brackets.
 * @param {string} selector
 * @param {RegExp} separator
 * @returns {string[]}
 */
function splitSelector(selector, separator) {
    /** @type {string[]} */
    const parts = []
    let current = ''
    let depth = 0
    for (const ch of selector) {
        if (ch === '(' || ch === '[') depth += 1
        if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
        if (depth === 0 && separator.test(ch)) { parts.push(current); current = ''; continue }
        current += ch
    }
    parts.push(current)
    return parts.map(part => part.trim()).filter(Boolean)
}

/**
 * Whether a rule styles a button itself, not something inside it or drawn by a pseudo-element.
 * @param {string} selector
 * @param {ReadonlySet<string>} buttonClasses
 * @returns {boolean}
 */
function targetsButton(selector, buttonClasses) {
    return splitSelector(selector, /,/).some((part) => {
        const subject = splitSelector(part, /[\s>+~]/).at(-1) ?? ''
        if (subject.includes('::')) return false
        const nested = [...subject.matchAll(/:(?:is|where)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].map(match => match[1] ?? '')
        const own = subject.replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '')
        return /^button(?![\w-])/.test(own)
            || [...own.matchAll(/\.([\w-]+)/g)].some(([, name = '']) => name === 'ai-btn' || name.startsWith('ai-btn--') || buttonClasses.has(name))
            || nested.some(inner => targetsButton(inner, buttonClasses))
    })
}

/**
 * The class names written on buttons in a TSX file. Attributes may contain functions, so braces and quotes are followed.
 * @param {string} source
 * @returns {string[]}
 */
export function buttonClassNames(source) {
    /** @type {string[]} */
    const names = []
    for (const match of source.matchAll(BUTTON_TAG_RE)) {
        let depth = 0
        let quote = ''
        let end = match.index
        for (; end < source.length; end += 1) {
            const ch = source[end]
            if (quote) {
                if (ch === '\\') end += 1
                else if (ch === quote) quote = ''
            } else if (ch === '"' || ch === '\'' || ch === '`') quote = ch
            else if (ch === '{') depth += 1
            else if (ch === '}') depth -= 1
            else if (ch === '>' && depth === 0) break
        }
        const value = /\bclassName=(?:"([^"]*)"|\{([^{}]*)\})/.exec(source.slice(match.index, end))
        const literals = value?.[1] !== undefined ? [value[1]] : [...(value?.[2] ?? '').matchAll(/'([^']*)'/g)].map(literal => literal[1] ?? '')
        names.push(...literals.flatMap(literal => literal.split(/\s+/)).filter(Boolean))
    }
    return names
}

/**
 * Check a single CSS file's contents against UI style token rules.
 * @param {string} source
 * @param {string} relativePath
 * @param {ReadonlySet<string>} [buttonClasses] classes that TSX puts on buttons
 * @returns {StyleViolation[]}
 */
export function checkCssSource(source, relativePath, buttonClasses = new Set()) {
    const file = normalizePath(relativePath)
    if (EXEMPT_FILES.has(file)) return []

    const lines = source.split(/\r?\n/)
    /** @type {Set<number>} */
    const allowLines = new Set()
    /** @type {Set<number>} */
    const standaloneAllowLines = new Set()
    /** @type {StyleViolation[]} */
    const violations = []
    /** @type {Array<{ raw: string; startLine: number; endLine: number; selector: string }>} */
    const declarations = []
    /** @type {string[]} */
    const preludes = []

    let line = 1
    let braceDepth = 0
    let parenDepth = 0
    let quote = ''
    let buf = ''
    let bufStartLine = 0

    const flushDeclaration = () => {
        const trimmed = buf.trim()
        if (braceDepth > 0 && trimmed && bufStartLine > 0) {
            declarations.push({ raw: trimmed, startLine: bufStartLine, endLine: line, selector: preludes.findLast(prelude => !prelude.startsWith('@')) ?? '' })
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
                preludes.push(buf.trim())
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
                preludes.pop()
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

        if (!file.startsWith(SHARED_UI_ROOT)) {
            const token = [...value.matchAll(VAR_CALL_RE)].map((match) => match[1] ?? '').find((name) => BUTTON_COLOR_TOKEN_RE.test(name))
            const reason = token !== undefined ? `"${token}" is a color of the shared buttons`
                : BUTTON_SIZE_PROP_RE.test(property) && targetsButton(decl.selector, buttonClasses) ? `"${property}: ${value}" changes the size of a button; use the standard size or the class "small"`
                    : BUTTON_LOOK_PROP_RE.test(property) && decl.selector.includes('[aria-pressed') && targetsButton(decl.selector, buttonClasses) ? `"${property}: ${value}" writes the look of a pressed button again`
                        : undefined
            if (reason !== undefined) {
                violations.push({ file, line: decl.startLine, property, message: `${reason}. Pick a purpose from section 3.2 of ${STYLE_GUIDE_PATH}, or explain an exception with /* ui-style-allow: <reason> */.` })
                continue
            }
        }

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
    const components = SCAN_ROOTS.flatMap((rootPath) => listFiles(join(rootDir, rootPath), '.tsx')).filter((path) => !path.endsWith('.test.tsx'))
    const buttonClasses = new Set(components.flatMap((path) => buttonClassNames(readFileSync(path, 'utf8'))))
    for (const rootPath of SCAN_ROOTS) {
        for (const fullPath of listFiles(join(rootDir, rootPath), '.css')) {
            const rel = normalizePath(relative(rootDir, fullPath))
            violations.push(...checkCssSource(readFileSync(fullPath, 'utf8'), rel, buttonClasses))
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
