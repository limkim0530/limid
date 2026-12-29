import type { Locator } from '@playwright/test'
import { expect } from './extension'

/** Every button is whole, reachable, at least 24 px and on one line with the others. The original has three, a result two. */
export async function expectBarButtons(bar: Locator, count: number): Promise<{ right: number }> {
    const checks = await bar.evaluate(row => {
        const tree = row.getRootNode() as Document | ShadowRoot
        const buttons = Array.from(row.querySelectorAll('button')).filter(button => !button.hidden)
        return buttons.map(button => {
            const box = button.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2
            const clipped: string[] = []
            if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) clipped.push('viewport')
            for (let parent = button.parentElement; parent; parent = parent.parentElement) {
                const rect = parent.getBoundingClientRect(), css = getComputedStyle(parent)
                const left = rect.left + parent.clientLeft, top = rect.top + parent.clientTop
                if (css.overflowY !== 'visible' && (box.top < top - 1 || box.bottom > top + parent.clientHeight + 1)) clipped.push(parent.className)
                if (css.overflowX !== 'visible' && (box.left < left - 1 || box.right > left + parent.clientWidth + 1)) clipped.push(parent.className)
            }
            return { clipped, hit: button.contains(tree.elementFromPoint(x, y)), y, left: box.left, right: box.right, target: Math.min(box.width, box.height) }
        })
    })
    expect(checks).toHaveLength(count)
    for (const button of checks) { expect(button.clipped).toEqual([]); expect(button.hit).toBe(true); expect(button.target).toBeGreaterThanOrEqual(24) }
    for (let index = 1; index < count; index++) {
        expect(Math.abs(checks[index - 1]!.y - checks[index]!.y)).toBeLessThan(1)
        expect(checks[index - 1]!.right).toBeLessThanOrEqual(checks[index]!.left)
    }
    return { right: checks.at(-1)!.right }
}

/** Check the untouched layout. Clicking or focusing first could scroll a clipped control into view. */
export async function expectSelectionBar(root: Locator, action: string, preview: string, cancelLabel = 'Cancel selection'): Promise<void> {
    const bar = root.locator('.selection-bar:visible')
    await expect(bar).toHaveCount(1)
    await expect(bar.locator('.selection-preview')).toHaveText(Array.from(preview).slice(0, 80).join(''))
    const submit = bar.getByRole('button', { name: action, exact: true })
    await expect(submit).toBeEnabled()
    const cancel = bar.getByRole('button', { name: cancelLabel, exact: true })
    await expect(cancel).toHaveAttribute('title', cancelLabel)
    const summary = await bar.evaluate(row => {
        const text = row.querySelector('.selection-preview')!, button = row.querySelector('button')!
        const css = getComputedStyle(text), box = text.getBoundingClientRect()
        const tools = row.closest('.ai-card__lookup-source')?.querySelector('.ai-card__original-tools')?.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(text)
        return {
            gap: button.getBoundingClientRect().left - box.right, width: box.width, textWidth: range.getBoundingClientRect().width,
            marker: css.borderLeftWidth, overflow: css.textOverflow, ellipsis: text.scrollWidth > text.clientWidth,
            bottom: box.bottom, toolsTop: tools?.top, right: row.getBoundingClientRect().right,
            backgrounds: [row, button].map(node => getComputedStyle(node).backgroundColor),
            forced: matchMedia('(forced-colors: active)').matches,
        }
    })
    expect(summary.marker).toBe('2px')
    expect(summary.gap).toBeGreaterThanOrEqual(0)
    expect(summary.gap).toBeLessThanOrEqual(8)
    expect(summary.overflow).toBe('ellipsis')
    if (!summary.forced) expect(summary.backgrounds).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
    expect(summary.width).toBeGreaterThan(12)
    expect(summary.width - summary.textWidth).toBeLessThan(12)
    if (summary.textWidth <= 40) expect(summary.ellipsis).toBe(false)
    if (preview.length > 80) expect(summary.ellipsis).toBe(true)
    const { right } = await expectBarButtons(bar, action === 'Look up' ? 3 : 2)
    // At large type even "Passage 24" can truncate, but only if the actions used all available room.
    if (summary.ellipsis) expect(Math.abs(summary.right - right)).toBeLessThan(1)
    if (summary.toolsTop !== undefined) expect(summary.bottom).toBeLessThanOrEqual(summary.toolsTop)
}
