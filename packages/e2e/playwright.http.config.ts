import { defineConfig } from '@playwright/test'
import base from './playwright.config.js'

const port = Number(process.env['DINKSTER_E2E_PORT'] ?? '15386')
if (
  !Number.isSafeInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  port === 5199 ||
  port === 3639
)
  throw new Error('DINKSTER_E2E_PORT must be a valid unprotected port')

export default defineConfig({
  testDir: './tests',
  testMatch: 'plain-http-startup.spec.ts',
  timeout: 30_000,
  workers: 1,
  reporter: 'line',
  use: {
    ...base.use,
    baseURL: `http://dinkster-http.test:${port}`,
    colorScheme: 'dark',
    launchOptions: {
      ...base.use?.launchOptions,
      args: [
        ...(base.use?.launchOptions?.args ?? []),
        '--host-resolver-rules=MAP dinkster-http.test 127.0.0.1',
        '--no-proxy-server',
      ],
    },
  },
  webServer: {
    command: `pnpm --filter @dinkster/app build && pnpm --filter @dinkster/app preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: '../..',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: 'dinkster-http.test',
      DINKSTER_NATIVE_BACKEND: 'http://127.0.0.1:9',
    },
  },
})
