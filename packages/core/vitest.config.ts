import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: { __DINKSTER_COMPARE_INTERFACES__: process.env['DINKSTER_COMPARE_INTERFACES'] === '1' },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
  },
})
