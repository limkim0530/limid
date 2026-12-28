import { defineConfig } from '@playwright/test'
import { availableParallelism } from 'node:os'

/**
 * E2E: loads the unpacked e2e build in Chromium and drives a fixture page
 * plus a local fake OpenAI-compatible server. Real providers are never used.
 */
export default defineConfig({
    testDir: './tests',
    timeout: 60_000,
    expect: { timeout: 10_000 },
    fullyParallel: false,
    // Each test owns its browser/profile/server, so browser tests of one file may run at the same time; never rely on their order.
    workers: Math.min(6, availableParallelism()),
    retries: 1,
    reporter: [['list']],
    // HWND focus/minimize use the shared desktop. Keep only these new native
    // activity cases out of the ordinary six-worker browser phase.
    projects: [
        { name: 'browser', fullyParallel: true, testIgnore: '**/quick-page-activity.spec.ts' },
        { name: 'native-activity', fullyParallel: false, testMatch: '**/quick-page-activity.spec.ts', dependencies: ['browser'] },
    ],
    use: {
        actionTimeout: 10_000,
        trace: 'on-first-retry',
    },
})
