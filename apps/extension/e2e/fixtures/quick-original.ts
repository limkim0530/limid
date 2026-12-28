import { expect, type Locator } from '@playwright/test'

export function expectReadingToolsGap(gap: number, short: boolean): void {
    expect(Math.abs(gap - (short ? 3 : 4))).toBeLessThanOrEqual(.05)
}

/** Also used for the loading fallback and the term in a full dictionary entry. */
export async function expectOriginalSpeaker(card: Locator, source: Locator): Promise<void> {
    const speaker = card.locator('.ai-card__speak-source')
    await expect(speaker).toHaveAccessibleName('Listen to original')
    const button = (await speaker.boundingBox())!, text = (await source.boundingBox())!
    const short = await card.evaluate(node => (node.getRootNode() as ShadowRoot).host.hasAttribute('data-short'))
    expectReadingToolsGap(button.y - text.y - text.height, short)
    const reading = (await card.locator('.ai-card__reading').boundingBox())!
    const inset = await source.evaluate(el => {
        const container = el.closest('.ai-card__controls, .ai-card__body > .ai-card__lookup-source')!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return { containerLeft: container.left, containerRight: container.right, leftDelta: box.left - (container.left + 1), rightDelta: box.right - (container.right - 1) }
    })
    expect(Math.abs(inset.leftDelta)).toBeLessThanOrEqual(.05)
    expect(Math.abs(inset.rightDelta)).toBeLessThanOrEqual(.05)
    expect(Math.abs(inset.containerLeft - reading.x - 12)).toBeLessThanOrEqual(.05)
    expect(Math.abs(reading.x + reading.width - inset.containerRight - 12)).toBeLessThanOrEqual(.05)
    await expect(speaker).toHaveAttribute('title', 'Read original')
    expect(button.x + button.width).toBeLessThan(text.x + text.width / 2)
    expect(await speaker.evaluate(el => {
        const box = el.getBoundingClientRect()
        return el.contains((el.getRootNode() as ShadowRoot).elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
    })).toBe(true)
}

/** Read the actual source. Compact history, like a new compact task, has no original region. */
export async function expectQuickOriginal(card: Locator, text: string | RegExp): Promise<void> {
    await expect(card.locator('.ai-card__source')).toHaveCount(0)
    const field = card.locator('.ai-card__lookup-source textarea[readonly]')
    if (await card.getAttribute('data-layout') === 'compact') {
        await expect(field).toHaveCount(0)
        return
    }
    await expect(field).toHaveValue(text)
    await expect(field).toBeVisible()
}
