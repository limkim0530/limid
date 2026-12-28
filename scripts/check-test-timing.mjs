// @ts-check
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ignored = new Set(['node_modules', '.output', '.wxt', '.git', 'test-results', 'playwright-report'])
const isTest = file => /\.(?:test|spec)\.(?:ts|tsx|mjs)$/.test(file) || /(?:^|\/)test-[^/]+\.mjs$/.test(file)

/** Includes new/untracked tests and their helpers, without reading generated builds. */
export function testTimingFiles(root) {
    const files = []
    function visit(directory) {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (ignored.has(entry.name)) continue
            const path = join(directory, entry.name)
            if (entry.isDirectory()) visit(path)
            else {
                const file = relative(root, path).replaceAll('\\', '/')
                if (isTest(file) || /\/(?:e2e\/fixtures|test-utils)\/.*\.(?:ts|tsx)$/.test(file)) files.push(file)
            }
        }
    }
    for (const directory of ['apps', 'packages', 'scripts']) visit(join(root, directory))
    return files.sort()
}

// These drivers have real polling/watchdogs or protocol pacing. Their delay is
// never evidence that a product action completed. Test callbacks get no exemption.
const timerHelpers = new Map([
    ['apps/extension/e2e/fixtures/fixture-server.ts', 'Protocol pacing; streaming assertions require a prearmed HTTP hold.'],
    ['apps/extension/e2e/fixtures/word-hover-server.ts', 'Protocol pacing; preview cancellation uses a hold.'],
    ['apps/extension/e2e/fixtures/native-contextual-visibility.ts', 'Native polling/cleanup and slow-host injection while the source clock is paused.'],
    ['apps/extension/e2e/fixtures/native-quick-window.ts', 'Bounded native desktop driver polling.'],
    ['apps/extension/e2e/fixtures/native-preparation-diagnostics.ts', 'Collection watchdog returns unavailable, never a successful observation.'],
    ['apps/extension/e2e/fixtures/frame-selection-diagnostics.ts', 'Collection watchdog returns unavailable, never a successful observation.'],
    ['apps/extension/e2e/fixtures/extension.ts', 'A stalled Worker read returns pending; a real close/fresh read must prove success.'],
    ['apps/extension/e2e/fixtures/frame-handoff-control.ts', 'Controlled native reply delay; callers advance the Worker clock.'],
    ['apps/extension/src/test-utils/fakes.ts', 'Stream pacing and bounded terminal polling; timing-sensitive callers use fake timers.'],
    ['packages/provider-clients/src/openai-chat/test-utils/fake-fetch.ts', 'Stream pacing; cancellation occurs synchronously on the observed delta.'],
])

function callsIn(node) {
    const calls = []
    function visit(child) {
        if (ts.isCallExpression(child)) calls.push(child)
        ts.forEachChild(child, visit)
    }
    visit(node)
    return calls
}

function nameOf(expression) {
    if (ts.isIdentifier(expression)) return expression.text
    if (ts.isPropertyAccessExpression(expression)) return expression.name.text
    if (ts.isElementAccessExpression(expression) && expression.argumentExpression && ts.isStringLiteral(expression.argumentExpression)) return expression.argumentExpression.text
    return ''
}

function ancestors(node) {
    const nodes = []
    for (let parent = node; parent; parent = parent.parent) nodes.push(parent)
    return nodes
}

function literal(node) {
    return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined
}

/** Narrow syntax gate, not a proof of arbitrary asynchronous behavior. */
export function checkTimingSource(file, source) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const calls = callsIn(tree), errors = []
    const e2e = file.includes('/e2e/tests/')
    const testNames = new Set(['test', 'it', 'controlled', 'base'])
    const timeoutNames = new Set(['setTimeout'])
    const sleeps = new Set()
    const promiseTimerNamespaces = new Set()
    for (const statement of tree.statements) {
        if (!ts.isImportDeclaration(statement) || !statement.importClause) continue
        if (literal(statement.moduleSpecifier) === 'node:timers/promises') {
            if (statement.importClause.name) promiseTimerNamespaces.add(statement.importClause.name.text)
            if (statement.importClause.namedBindings && ts.isNamespaceImport(statement.importClause.namedBindings)) promiseTimerNamespaces.add(statement.importClause.namedBindings.name.text)
        }
        if (!statement.importClause.namedBindings || !ts.isNamedImports(statement.importClause.namedBindings)) continue
        for (const binding of statement.importClause.namedBindings.elements) {
            const original = (binding.propertyName ?? binding.name).text
            if (original === 'test' || original === 'it') testNames.add(binding.name.text)
            if (original === 'setTimeout' && literal(statement.moduleSpecifier)?.startsWith('node:timers')) {
                if (literal(statement.moduleSpecifier)?.endsWith('/promises')) sleeps.add(binding.name.text)
                else timeoutNames.add(binding.name.text)
            }
        }
    }
    const bodies = calls.flatMap(call => {
        const expression = call.expression.getText(tree)
        const root = expression.match(/^[\w$]+/)?.[0]
        if (!testNames.has(root) || /\.(?:describe|extend|use)\b/.test(expression)) return []
        const body = call.arguments.find(argument => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))
        return body ? [body] : []
    })
    const fakeHooks = calls.filter(call => nameOf(call.expression) === 'beforeEach' && call.arguments.some(argument => callsIn(argument).some(child => nameOf(child.expression) === 'useFakeTimers')))
        .map(call => ancestors(call).find(parent => ts.isBlock(parent) || ts.isSourceFile(parent)))
    const bodyFor = node => bodies.filter(body => body.pos <= node.pos && body.end >= node.end).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0]
    function fakeTime(node) {
        const body = bodyFor(node) ?? ancestors(node).find(parent => ts.isFunctionLike(parent))
        const switches = body ? callsIn(body).filter(call => call.pos < node.pos && ['useFakeTimers', 'useRealTimers'].includes(nameOf(call.expression))) : []
        if (switches.length) return nameOf(switches.at(-1).expression) === 'useFakeTimers'
        return fakeHooks.some(owner => ancestors(node).includes(owner))
    }
    function report(node, rule, message) {
        const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
        errors.push({ file, line, rule, message })
    }
    function watchdog(call) {
        const callback = call.arguments[0]
        if (!callback) return false
        if (ts.isIdentifier(callback)) return /^reject/.test(callback.text)
        return callsIn(callback).some(child => /^reject/.test(nameOf(child.expression)))
    }
    function controlledBefore(node, names, beforeAction = true) {
        const body = bodyFor(node)
        if (!body) return false
        const prior = callsIn(body).filter(call => call.pos < node.pos)
        const action = beforeAction && prior.filter(call => ['click', 'run', 'translate', 'generate', 'retryTranslation', 'chooseQuickSource', 'clickQuickBranch'].includes(nameOf(call.expression))).at(-1)
        const control = prior.filter(call => names.has(nameOf(call.expression)) && (!action || call.pos < action.pos)).at(-1)
        if (!control) return false
        const declaration = ancestors(control).find(parent => ts.isVariableDeclaration(parent))
        const releaseName = declaration && ts.isIdentifier(declaration.name) ? declaration.name.text : undefined
        return !releaseName || !prior.some(call => call.pos > control.pos && ts.isIdentifier(call.expression) && call.expression.text === releaseName)
    }
    const holds = new Set(['holdNextStream'])
    const requestHolds = new Set(['holdNextStream', 'holdNextResponse'])
    const speech = new Set(['recordPageSpeech', 'recordContentSpeech', 'speechStub'])
    for (const call of calls) {
        const name = nameOf(call.expression)
        const permittedHelper = timerHelpers.has(file) && !bodyFor(call)
        const testBudget = name === 'setTimeout' && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression) && testNames.has(call.expression.expression.text)
        const timerBridge = name === 'setTimeout' && call.arguments.length && ts.isIdentifier(call.arguments[0])
            && ancestors(call).some(parent => ts.isCallExpression(parent) && nameOf(parent.expression) === 'mock' && literal(parent.arguments[0]) === 'node:timers')
            && ancestors(call).some(parent => ts.isFunctionLike(parent) && parent.parameters.some(parameter => parameter.name.getText(tree) === call.arguments[0].getText(tree)))
        if (name === 'waitForTimeout') report(call, 'fixed-wait', 'Wait for an observable state/event, or advance the clock in the actual execution world.')
        if (timeoutNames.has(name) && !testBudget && !timerBridge && call.arguments.length && !ts.isNumericLiteral(call.arguments[0]) && !ts.isSpreadElement(call.arguments[0]) && !watchdog(call) && !fakeTime(call) && !permittedHelper) {
            report(call, 'uncontrolled-timer', 'Successful timer callbacks need fake time; a new timed helper needs an explicit pacing/polling review.')
        }
        const promiseSleep = sleeps.has(name) || name === 'setTimeout' && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression) && promiseTimerNamespaces.has(call.expression.expression.text)
        if (promiseSleep && call.arguments.length && !permittedHelper) {
            report(call, 'fixed-sleep', 'A real delay cannot prove readiness, cancellation or a pending state.')
        }
        if (e2e && name === 'toHaveAttribute' && literal(call.arguments[0]) === 'data-status' && ['streaming', 'running', 'translating'].includes(literal(call.arguments[1]))) {
            if (!controlledBefore(call, holds)) report(call, 'unheld-stream', 'Prearm server.holdNextStream() before triggering this request; release or abort after asserting the intermediate state.')
        }
        if (e2e && name === 'toBe' && call.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword && /\.aborted\b/.test(call.expression.getText(tree)) && !/![\w$]+\.aborted\b/.test(call.expression.getText(tree)) && !controlledBefore(call, requestHolds, false)) {
            report(call, 'unheld-abort', 'Hold the request before it is sent; otherwise it can finish on its own before the abort arrives.')
        }
        if (e2e && name === 'click' && ts.isPropertyAccessExpression(call.expression)) {
            const target = call.expression.expression
            if (ts.isCallExpression(target) && nameOf(target.expression) === 'getByRole' && literal(target.arguments[0]) === 'button') {
                const options = target.arguments[1]
                const buttonName = options && ts.isObjectLiteralExpression(options) ? options.properties.find(property => ts.isPropertyAssignment(property) && nameOf(property.name) === 'name') : undefined
                if (buttonName && ['Stop', '停止'].includes(literal(buttonName.initializer)) && !controlledBefore(call, holds) && !controlledBefore(call, speech)) {
                    report(call, 'unheld-stop', 'Keep the translation/speech operation pending before the real Stop interaction.')
                }
            } else if (ts.isCallExpression(target) && ['button', 'actionButton'].includes(nameOf(target.expression)) && target.arguments.some(argument => ['Stop', '停止'].includes(literal(argument)))) {
                if (!controlledBefore(call, holds) && !controlledBefore(call, speech)) report(call, 'unheld-stop', 'Keep the translation/speech operation pending before the real Stop interaction.')
            }
        }
    }
    function strings(node) {
        if (e2e && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /^sk-[\w-]*slow(?:$|-)/.test(node.text)) {
            report(node, 'slow-provider', 'Use an explicit response hold instead of a slow Provider key to preserve an intermediate state.')
        }
        ts.forEachChild(node, strings)
    }
    strings(tree)
    return errors
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const root = process.cwd(), files = testTimingFiles(root)
    const errors = files.flatMap(file => checkTimingSource(file, readFileSync(join(root, file), 'utf8')))
    for (const error of errors) console.error(`${error.file}:${error.line} [${error.rule}] ${error.message}`)
    if (errors.length) process.exitCode = 1
    else console.log(`Test timing OK: ${files.filter(isTest).length} test files and ${files.filter(file => !isTest(file)).length} helpers. The rules are in apps/extension/e2e/README.md.`)
}
