import { defineConfig } from 'vitest/config'

/**
 * One Vitest process, one project per runtime boundary.
 *
 * Packages run in a plain Node environment on purpose: Core, Contracts,
 * Model Capabilities and Provider clients must not need DOM or Chrome mocks.
 * Only the extension app gets jsdom, and only for UI/state-machine tests.
 */
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: 'contracts',
                    root: './packages/contracts',
                    environment: 'node',
                    include: ['src/**/*.test.ts'],
                },
            },
            {
                test: {
                    name: 'core',
                    root: './packages/core',
                    environment: 'node',
                    include: ['src/**/*.test.ts'],
                },
            },
            {
                test: {
                    name: 'model-capabilities',
                    root: './packages/model-capabilities',
                    environment: 'node',
                    include: ['src/**/*.test.ts'],
                },
            },
            {
                test: {
                    name: 'provider-clients',
                    root: './packages/provider-clients',
                    environment: 'node',
                    include: ['src/**/*.test.ts'],
                },
            },
            {
                test: {
                    name: 'extension',
                    root: './apps/extension',
                    environment: 'jsdom',
                    include: ['src/**/*.test.{ts,tsx}', 'e2e/fixtures/frame-selection-diagnostics.test.ts', 'e2e/fixtures/frame-selection-diagnostics-observer.test.ts', 'e2e/fixtures/frame-selection-diagnostics-kernel.test.ts', 'e2e/fixtures/bfcache.test.ts', 'e2e/fixtures/bfcache-observer.test.ts', 'e2e/fixtures/native-preparation-diagnostics.test.ts', 'e2e/fixtures/native-preparation-diagnostics-observer.test.ts', 'e2e/fixtures/stream-hold.test.ts'],
                },
            },
        ],
    },
})
