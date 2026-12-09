import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './test',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:5287',
    browserName: 'chromium',
    launchOptions: {
      // Chromium can copy an empty surface before its first frame (crbug.com/590196353).
      ignoreDefaultArgs: ['--enable-features=CDPScreenshotNewSurface'],
    },
    viewport: { width: 1280, height: 900 },
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 5287 --strictPort',
    url: 'http://127.0.0.1:5287/account-view.js',
    reuseExistingServer: false,
  },
})
