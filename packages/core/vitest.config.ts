import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: { __DINKSTER_COMPARE_INTERFACES__: true },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
  },
})
