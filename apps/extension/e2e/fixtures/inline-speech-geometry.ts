import type { Locator } from '@playwright/test'
import { expect } from './extension'

/** Measure the painted SVG against the actual content box, including fractional CSS pixels. */
export async function inlineSpeechGeometry(buttons: Locator, target: number, scale: number) {
    const metrics = await buttons.evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node), box = node.getBoundingClientRect(), svg = node.querySelector('svg')!
        const icon = svg.getBoundingClientRect(), iconStyle = getComputedStyle(svg)
        const padding = [style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map(Number.parseFloat)
        return {
            button: { width: box.width, height: box.height }, padding, shrink: iconStyle.flexShrink,
            icon: { width: icon.width, height: icon.height }, viewBox: svg.getAttribute('viewBox'), stroke: svg.getAttribute('stroke-width'), standard: svg.classList.contains('ui-icon'),
            content: { left: icon.left - box.left - parseFloat(style.borderLeftWidth) - padding[0]!, top: icon.top - box.top - parseFloat(style.borderTopWidth) - padding[1]!, right: box.right - parseFloat(style.borderRightWidth) - padding[2]! - icon.right, bottom: box.bottom - parseFloat(style.borderBottomWidth) - padding[3]! - icon.bottom },
        }
    }))
    expect(metrics.length).toBeGreaterThan(0)
    for (const metric of metrics) {
        expect(metric.padding).toEqual([0, 0, 0, 0]); expect(metric.shrink).toBe('0')
        expect(metric.button.width).toBeCloseTo(target * scale, 1); expect(metric.button.height).toBeCloseTo(target * scale, 1)
        expect(metric.icon.width).toBeCloseTo(16 * scale, 1); expect(metric.icon.height).toBeCloseTo(16 * scale, 1)
        expect(metric.standard).toBe(true); expect(metric.viewBox).toBe('0 0 24 24'); expect(metric.stroke).toBe('1.5')
        for (const margin of Object.values(metric.content)) expect(margin).toBeGreaterThanOrEqual(-.01)
    }
    return metrics
}

/** Check the active glyph's actual system roles, including a pointer left over the button. */
export async function inlineSpeechForcedColors(button: Locator) {
    const paint = await button.evaluate(node => {
        const reference = document.createElement('span')
        reference.hidden = true; reference.style.forcedColorAdjust = 'none'; node.ownerDocument.body.append(reference)
        try {
            reference.style.color = 'Highlight'; const highlight = getComputedStyle(reference).color
            reference.style.color = 'HighlightText'; const highlightText = getComputedStyle(reference).color
            const style = getComputedStyle(node), glyph = getComputedStyle(node.querySelector('svg path')!)
            const luminance = (color: string) => {
                const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) / 255)
                    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
                return .2126 * rgb[0]! + .7152 * rgb[1]! + .0722 * rgb[2]!
            }
            const a = luminance(style.backgroundColor), b = luminance(glyph.stroke)
            return { highlight, highlightText, background: style.backgroundColor, stroke: glyph.stroke, adjustment: glyph.forcedColorAdjust, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
        } finally { reference.remove() }
    })
    expect(paint.background).toBe(paint.highlight); expect(paint.stroke).toBe(paint.highlightText)
    expect(paint.adjustment).toBe('none'); expect(paint.contrast).toBeGreaterThanOrEqual(3)
    return paint
}
