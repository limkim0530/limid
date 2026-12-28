import { expect, type BrowserContext, type Page } from '@playwright/test'

/** The stored agreement (packages/contracts/src/consent.ts). */
export const AGREEMENT = { consent: { version: 1, acceptedAt: 0 } }

/** The Options page that a fresh profile opens on installation, once it has loaded. */
export async function installedOptions(context: BrowserContext): Promise<Page> {
    const opened = (): Page | undefined => context.pages().find((page) => page.url().endsWith('/options.html'))
    await expect.poll(() => opened() !== undefined, { message: 'The install-time Options page did not open' }).toBe(true)
    const page = opened()!
    await page.waitForLoadState('load')
    return page
}

/** Every profile is new: agree to the first-use notice in storage, so that the test starts from a usable extension. */
export async function agreeOnInstall(context: BrowserContext): Promise<void> {
    await (await installedOptions(context)).evaluate((agreement) => chrome.storage.local.set(agreement), AGREEMENT)
}
