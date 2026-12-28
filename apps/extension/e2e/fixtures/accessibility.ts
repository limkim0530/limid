import AxeBuilder from '@axe-core/playwright'
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

export const WCAG_A_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] as const

export interface AccessibilityState {
    surface: 'options' | 'sidepanel' | 'engine-self-check'
    locale: 'en' | 'zh-CN'
    theme: 'light' | 'dark'
    state: string
}

/** The caller proves readiness. Each call scans the entire document exactly once. */
export async function analyzeAccessibility(page: Page, info: TestInfo, state: AccessibilityState) {
    const results = await new AxeBuilder({ page }).withTags([...WCAG_A_AA_TAGS]).analyze()
    // Keep unresolved engine findings separate, with read-only evidence for manual review.
    const incompleteReview = await page.evaluate(rules => rules.flatMap(rule => rule.targets.map(target => {
        const selector = target.length === 1 && typeof target[0] === 'string' ? target[0] : undefined
        const element = selector ? document.querySelector(selector) : null
        if (!element) return { rule: rule.id, target, unresolved: true }
        const style = getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        const backgrounds: { element: string; color: string; image: string; opacity: string }[] = []
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
            const computed = getComputedStyle(ancestor)
            backgrounds.push({ element: ancestor.tagName + (ancestor.id ? '#' + ancestor.id : ''), color: computed.backgroundColor, image: computed.backgroundImage, opacity: computed.opacity })
        }
        const controls = element.getAttribute('aria-controls')
        const controlled = controls ? document.getElementById(controls) : null
        const label = controlled?.getAttribute('aria-labelledby')
        return {
            rule: rule.id, target, unresolved: false,
            foreground: style.color, fontSize: style.fontSize, fontWeight: style.fontWeight, backgrounds,
            overlayStack: document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2).map(node => {
                const computed = getComputedStyle(node)
                return { element: node.tagName + (node.id ? '#' + node.id : '') + '.' + node.className, background: computed.backgroundColor, pointerEvents: computed.pointerEvents }
            }),
            controls, controlled: controlled ? { id: controlled.id, role: controlled.getAttribute('role'), hidden: controlled.hidden, name: label ? document.getElementById(label)?.textContent : null } : null,
        }
    })), results.incomplete.map(rule => ({ id: rule.id, targets: rule.nodes.map(node => node.target) })))
    const name = 'axe-' + [state.surface, state.locale, state.theme, state.state].join('-')
    const path = info.outputPath(name + '.json')
    await writeFile(path, JSON.stringify({
        state,
        viewport: page.viewportSize(),
        browserVersion: page.context().browser()?.version(),
        rules: WCAG_A_AA_TAGS,
        results,
        incompleteReview,
    }, null, 2))
    await info.attach(name, { path, contentType: 'application/json' })
    return results
}

export async function expectAccessible(page: Page, info: TestInfo, state: AccessibilityState): Promise<void> {
    const results = await analyzeAccessibility(page, info, state)
    const failures = results.violations.map(rule => ({
        id: rule.id,
        impact: rule.impact,
        help: rule.help,
        helpUrl: rule.helpUrl,
        nodes: rule.nodes.map(node => ({ target: node.target, failureSummary: node.failureSummary })),
    }))
    expect(results.violations, JSON.stringify({ state, failures }, null, 2)).toEqual([])
}

/** Sides on which the focus ring of the focused element is cut off by a clipping ancestor or the window. */
export const cutFocusRing = (page: Page): Promise<string[]> => page.evaluate(() => {
    const element = document.activeElement
    if (!element || element === document.body) return ['nothing is focused']
    const style = getComputedStyle(element), rect = element.getBoundingClientRect()
    if (style.outlineStyle === 'none' || parseFloat(style.outlineWidth) < 2) return ['no ring']
    // Fractional layout may round a ring that touches the edge.
    const grow = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset) - .5
    const cuts: string[] = []
    const compare = (name: string, left: number, top: number, right: number, bottom: number, x = true, y = true): void => {
        if (x && rect.left - grow < left) cuts.push('left: ' + name)
        if (x && rect.right + grow > right) cuts.push('right: ' + name)
        if (y && rect.top - grow < top) cuts.push('top: ' + name)
        if (y && rect.bottom + grow > bottom) cuts.push('bottom: ' + name)
    }
    for (let node: Element | null = element; node && getComputedStyle(node).position !== 'fixed'; node = node.parentElement) {
        const parent: Element | null = node.parentElement
        if (!parent) break
        const clip = getComputedStyle(parent), box = parent.getBoundingClientRect()
        const left = box.left + parent.clientLeft, top = box.top + parent.clientTop
        compare(parent.className || parent.tagName, left, top, left + parent.clientWidth, top + parent.clientHeight, clip.overflowX !== 'visible', clip.overflowY !== 'visible')
    }
    compare('window', 0, 0, innerWidth, innerHeight)
    return cuts
})

/** axe does not measure placeholder text, so its contrast against the field is checked here. */
export const placeholderContrast = (field: Locator): Promise<number> => field.evaluate(element => {
    const channels = (color: string): number[] => {
        const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)
        if (!match) throw new Error('Expected an opaque colour, received ' + color)
        return match.slice(1).map(Number)
    }
    const luminance = (color: string): number => {
        const [red = 0, green = 0, blue = 0] = channels(color).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        return .2126 * red + .7152 * green + .0722 * blue
    }
    const text = luminance(getComputedStyle(element, '::placeholder').color), field = luminance(getComputedStyle(element).backgroundColor)
    return (Math.max(text, field) + .05) / (Math.min(text, field) + .05)
})
