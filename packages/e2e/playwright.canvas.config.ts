// pnpm --filter @dinkster/e2e exec playwright test --config=playwright.canvas.config.ts
import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:49226'
export default defineConfig({
  testDir: './tests',
  testMatch: 'canvas-edit-cost.spec.ts',
  workers: 1,
  use: { baseURL },
  projects: [
    { name: 'bench-chromium', use: { browserName: 'chromium' } },
    { name: 'bench-firefox', use: { browserName: 'firefox' } },
  ],
  webServer: {
    command: 'pnpm --filter @dinkster/app exec vite build --mode test --outDir node_modules/.bench && pnpm --filter @dinkster/app exec vite preview --outDir node_modules/.bench --host 127.0.0.1 --port 49226 --strictPort',
    cwd: '../..',
    env: { DINKSTER_NATIVE_BACKEND: 'http://127.0.0.1:9' },
    url: baseURL,
    timeout: 180_000,
  },
})
