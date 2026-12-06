import { defineConfig } from '@playwright/test'
import base from './playwright.config.js'

export default defineConfig({
  ...base,
  workers: 2,
  testIgnore: [],
  testMatch: ['**/canvas-equivalence.spec.ts'],
})
