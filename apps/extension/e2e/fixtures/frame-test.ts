import type { Frame, Page } from '@playwright/test'
import { test as base } from './extension'
import { startFramePageServer, type FramePageServer } from './frame-page'
import { waitForFrameKernelReady } from './frame-context'

interface FramePageFixture extends FramePageServer {
    open(): Promise<Page>
    frame(page: Page, name: string): Frame
}
export const test = base.extend<{ framePage: FramePageFixture }>({
    framePage: async ({ context, extensionId }, use) => {
        const server = await startFramePageServer()
        try {
            await use({ ...server, open: async () => {
                const page = await context.newPage()
                await page.goto(server.url)
                await waitForFrameKernelReady(page, page.mainFrame(), extensionId)
                return page
            }, frame: (page, name) => {
                const frame = page.frame({ name: 'frame-' + name })
                if (!frame) throw new Error('No fixture frame ' + name)
                return frame
            } })
        } finally { await server.close() }
    },
})
