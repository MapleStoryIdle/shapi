import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config'

export default mergeConfig(
    viteConfig,
    defineConfig({
        test: {
            // Keep local jsdom suites from competing with every running session.
            maxWorkers: process.env.CI ? undefined : 2,
            globals: false,
            environment: 'jsdom',
            include: ['src/**/*.test.{ts,tsx}'],
            setupFiles: ['./src/test/setup.ts'],
        },
    })
)
