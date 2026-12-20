import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
    test: {
        // The isolated Hub config is a process-wide temp-file handoff from
        // globalSetup. Keep local runs single-worker so a worker cannot race
        // config cleanup or mutate shared test environment state.
        maxWorkers: process.env.CI ? undefined : 1,
        globals: false,
        environment: 'node',
        include: ['src/**/*.test.ts'],
        globalSetup: './src/test/globalSetup.ts',
        setupFiles: './src/test/setup.ts',
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json', 'html'],
            exclude: [
                'node_modules/**',
                'dist/**',
                '**/*.d.ts',
                '**/*.config.*',
                '**/mockData/**',
            ],
        },
    },
    resolve: {
        alias: {
            '@': resolve('./src'),
        },
    },
})
