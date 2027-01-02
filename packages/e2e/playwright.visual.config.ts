import { readFileSync, readdirSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import base from './playwright.config.js'

const specs = readdirSync(new URL('./tests/', import.meta.url)).filter(
  (name) =>
    name.endsWith('.spec.ts') &&
    /toHaveScreenshot|toMatchSnapshot/.test(
      readFileSync(new URL(`./tests/${name}`, import.meta.url), 'utf8'),
    ),
)

export default defineConfig({
  ...base,
  // Visual cases own their browser context and route mocks, not a shared engine.
  fullyParallel: true,
  workers: 2,
  projects: [
    {
      name: 'visual',
      testMatch: [
        ...specs,
        'canvas-work-counts.spec.ts',
        'canvas-edit-cost.spec.ts',
        'node-preview-info.spec.ts',
        'settings-keybindings.spec.ts',
        'installation-history.spec.ts',
        'video-timeline-playback.spec.ts',
      ].map((name) => `tests/${name}`),
    },
  ],
})
