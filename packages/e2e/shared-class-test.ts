import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import { sharedClasses, watchSharedClasses } from './shared-classes.js'

export * from '@playwright/test'
declare global {
  interface Window {
    __dinksterSharedClasses?: { flush(): string[] }
  }
}

export const test = base.extend<{
  sharedClassMonitor: (context: BrowserContext) => Promise<void>
}>({
  sharedClassMonitor: [
    async ({ browser }, use) => {
      const violations = new Set<string>()
      const contexts = new Set<BrowserContext>()
      const script = `window.__dinksterSharedClasses ??= (${watchSharedClasses.toString()})(${JSON.stringify(sharedClasses)}, document, errors => window.__dinksterClassViolation(errors))`
      const flush = async (page: Page) => {
        for (const frame of page.frames())
          if (!frame.isDetached())
            for (const error of await frame.evaluate(
              () => window.__dinksterSharedClasses?.flush() ?? [],
            ))
              violations.add(error)
      }
      const install = async (context: BrowserContext) => {
        if (contexts.has(context)) return
        contexts.add(context)
        await context.exposeBinding(
          '__dinksterClassViolation',
          (_source, errors: string[]) => {
            errors.forEach((error) => violations.add(error))
          },
        )
        await context.addInitScript({ content: script })
        context.on('page', (page) => {
          const close = page.close.bind(page)
          page.close = async (options) => {
            if (!page.isClosed()) await flush(page)
            await close(options)
          }
        })
        const close = context.close.bind(context)
        context.close = async (options) => {
          for (const page of context.pages()) await flush(page)
          await close(options)
        }
        for (const page of context.pages()) await page.evaluate(script)
      }
      const newContext = browser.newContext
      const newPage = browser.newPage
      browser.newContext = async (options) => {
        const context = await newContext.call(browser, options)
        await install(context)
        return context
      }
      browser.newPage = async (options) => {
        const page = await newPage.call(browser, options)
        await install(page.context())
        await page.evaluate(script)
        return page
      }
      try {
        await use(install)
      } finally {
        browser.newContext = newContext
        browser.newPage = newPage
        for (const context of contexts)
          for (const page of context.pages()) await flush(page)
        expect(
          [...violations],
          'Classes outside the shared stylesheet',
        ).toEqual([])
      }
    },
    { auto: true },
  ],
})
