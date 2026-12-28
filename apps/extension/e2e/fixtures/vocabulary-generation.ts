import type { Page } from '@playwright/test'
import { expect } from './extension'

/** Hold real Worker replies without adding any ownership checks to the test seam. */
export async function holdGenerationReads(page: Page): Promise<void> {
    await page.evaluate(() => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime)
        const held: { ready: boolean; reply?: unknown; resolve(value: unknown): void; reject(error: Error): void }[] = []
        const controls = { held }
        Object.assign(window, { __limidE2EGeneration: controls })
        chrome.runtime.sendMessage = (request: unknown) => {
            const reply: Promise<unknown> = send(request)
            if (!request || typeof request !== 'object' || !('type' in request) || request.type !== 'vocabulary.generation.words') return reply
            return new Promise((resolve, reject) => {
                const item: { ready: boolean; reply: unknown; resolve(value: unknown): void; reject(error: Error): void } = { ready: false, reply: undefined, resolve, reject }
                held.push(item)
                void reply.then(value => { item.reply = value; item.ready = true }, (error: unknown) => { reject(error instanceof Error ? error : new Error('Worker read failed', { cause: error })) })
            })
        }
    })
}

export async function releaseGenerationRead(page: Page, index: number, outcome: 'success' | 'failure' = 'success'): Promise<void> {
    await expect.poll(() => page.evaluate(index => {
        const controls = (window as unknown as { __limidE2EGeneration: { held: { ready: boolean }[] } }).__limidE2EGeneration
        return controls.held[index]?.ready
    }, index)).toBe(true)
    await page.evaluate(({ index, outcome }) => {
        const controls = (window as unknown as { __limidE2EGeneration: { held: { reply: unknown; resolve(value: unknown): void; reject(error: Error): void }[] } }).__limidE2EGeneration
        const held = controls.held[index]!
        if (outcome === 'success') held.resolve(held.reply)
        else held.reject(new Error('Controlled stale vocabulary read'))
    }, { index, outcome })
}
