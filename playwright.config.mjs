import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
    testDir: 'tests', testMatch: '*.spec.mjs', timeout: 60000, fullyParallel: true, workers: 4,
    use: { baseURL: 'http://127.0.0.1:4174', screenshot: 'only-on-failure' },
    webServer: { command: 'node scripts/serve.mjs dist 4174', url: 'http://127.0.0.1:4174', reuseExistingServer: false },
    projects: [
        { name: 'iphone', testIgnore: '**/touch*', use: { ...devices['iPhone 15'] } },
        { name: 'ipad', testIgnore: '**/touch*', use: { ...devices['iPad Pro 11 landscape'] } },
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ],
})
