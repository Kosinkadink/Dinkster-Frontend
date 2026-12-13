// Native discovery loads the live CheckpointLoaderSimple schema without
// seeded editing documents; ownership acknowledgments use the shared fixture.
import { expect, nativeTest as test, skipWithoutNativeCatalog, waitForWorkspaceReady, type Page } from './fixtures.js'

async function paintNode(page: Page, width?: number): Promise<{
  calls: string[]
  textBounds: { text: string; left: number; right: number }[]
  field: { left: number; right: number }
  nodeWidth: number
  minimumWidth: number
  clip: { x: number; y: number; width: number; height: number }
}> {
  if (width !== undefined) {
    await page.evaluate((nodeWidth) => {
      const tab = window.__dinksterTest!.app.activeTab()!
      tab.store.dispatch({
        command: 'view.setNodeSize',
        params: { graphId: tab.store.doc.root, nodeId: 'loader', size: { width: nodeWidth, height: 100 } },
      })
    }, width)
    await expect.poll(() => page.evaluate((requested) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'loader')!
      return node.layout.width === Math.max(requested, node.layout.minWidth)
    }, width)).toBe(true)
  }
  return page.evaluate(() => {
    const test = window.__dinksterTest!
    const calls: string[] = []
    const textBounds: { text: string; left: number; right: number }[] = []
    const restore = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype].map((prototype) => {
      const original = prototype.fillText
      prototype.fillText = function (text, x, y, maxWidth) {
        calls.push(text)
        const width = Math.min(this.measureText(text).width, maxWidth ?? Infinity)
        const left = x - (this.textAlign === 'right' || this.textAlign === 'end' ? width : this.textAlign === 'center' ? width / 2 : 0)
        textBounds.push({ text, left, right: left + width })
        if (maxWidth === undefined) return original.call(this, text, x, y)
        return original.call(this, text, x, y, maxWidth)
      }
      return () => { prototype.fillText = original }
    })
    try {
      const renderer = test.renderer! as unknown as { invalidate(): void; renderNow(): void }
      renderer.invalidate()
      renderer.renderNow()
    } finally {
      for (const reset of restore) reset()
    }
    const node = test.renderer!.getScene().nodes.find((candidate) => candidate.id === 'loader')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = test.renderer!.getViewport()
    const padding = test.renderer!.getDesignTokens().padX
    return {
      calls,
      textBounds,
      field: { left: node.x + padding, right: node.x + node.layout.width - padding },
      nodeWidth: node.layout.width,
      minimumWidth: node.layout.minWidth,
      clip: {
        x: canvas.left + (node.x - 8) * viewport.scale + viewport.x,
        y: canvas.top + (node.y - 8) * viewport.scale + viewport.y,
        width: (node.layout.width + 16) * viewport.scale,
        height: (node.layout.height + 16) * viewport.scale,
      },
    }
  })
}

test.beforeEach(async ({ page, request }, testInfo) => {
  await skipWithoutNativeCatalog(request, testInfo)
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 })
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'widget-value-presentation', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: { loader: { id: 'loader', type: 'CheckpointLoaderSimple', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      } },
      view: { graphs: { g0: { nodes: { loader: { position: { x: 100, y: 100 } } } } } },
    }, 'Widget Value Presentation')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'loader')
    return node?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'ckpt_name') ?? false
  })).toBe(true)
})

test('ASSET rows preserve readable labels and fit long filenames', async ({ page }) => {
  const natural = await paintNode(page)
  expect(natural.calls).toContain('ckpt name')
  await test.info().attach('asset-label-default-width', {
    body: await page.screenshot({ clip: natural.clip, animations: 'disabled' }),
    contentType: 'image/png',
  })

  const narrow = await paintNode(page, 160)
  expect(narrow.nodeWidth).toBe(narrow.minimumWidth)
  expect(narrow.calls).toContain('ckpt name')
  await test.info().attach('asset-label-narrow-width', {
    body: await page.screenshot({ clip: narrow.clip, animations: 'disabled' }),
    contentType: 'image/png',
  })

  const longName = 'this-is-a-very-long-checkpoint-name-that-must-ellipsize.safetensors'
  expect(await page.evaluate(async (name) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    return (await app.dispatchTo(tab, {
      command: 'node.setValue',
      params: {
        graphId: tab.store.doc.root,
        nodeId: 'loader',
        inputId: 'ckpt_name',
        value: {
          digest: `blake3:${'0'.repeat(64)}`,
          name,
          size: 1,
          mediaType: 'application/octet-stream',
          virtualPath: `checkpoints/${name}`,
        },
      },
    })).ok
  }, longName)).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'loader')!
    return (node.node.values.ckpt_name as { name?: string } | undefined)?.name
  })).toBe(longName)
  const populated = await paintNode(page, 140)
  expect(populated.nodeWidth).toBe(populated.minimumWidth)
  await test.info().attach('asset-long-value-narrow-width', {
    body: await page.screenshot({ clip: populated.clip, animations: 'disabled' }),
    contentType: 'image/png',
  })
  expect(populated.calls).not.toContain(longName)
  const narrowLabel = populated.calls.find((call) => call.startsWith('ckp'))
  expect(narrowLabel).toMatch(/^ckp[a-z ]*\.\.\.$/)
  // The extension cannot fit; retain a readable beginning instead.
  const narrowName = populated.calls.find((call) => call.startsWith('this'))
  expect(narrowName).toMatch(/^this.*\.\.\.$/)
  expect(longName.startsWith(narrowName!.slice(0, -3))).toBe(true)
  for (const text of [narrowLabel!, narrowName!]) {
    const bounds = populated.textBounds.filter((call) => call.text === text)
    expect(bounds.length).toBeGreaterThan(0)
    for (const bound of bounds) {
      expect(bound.left).toBeGreaterThanOrEqual(populated.field.left)
      expect(bound.right).toBeLessThanOrEqual(populated.field.right)
    }
  }
  const populatedWide = await paintNode(page, 320)
  expect(populatedWide.nodeWidth).toBe(320)
  expect(populatedWide.calls).not.toContain(longName)
  const fileName = populatedWide.calls.find((call) => call.endsWith('.safetensors'))
  expect(fileName).toMatch(/^this-.*\.\.\..+\.safetensors$/)
  expect(fileName!.replace('...', '').length).toBeGreaterThan(narrowName!.replace('...', '').length)
  const [beginning, ending] = fileName!.split('...')
  expect(longName.startsWith(beginning!)).toBe(true)
  expect(longName.endsWith(ending!)).toBe(true)
  await test.info().attach('asset-long-value-wide-width', {
    body: await page.screenshot({ clip: populatedWide.clip, animations: 'disabled' }),
    contentType: 'image/png',
  })
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const node = tab.store.doc.graphs.g0!.nodes.loader!
    return (await app.dispatchTo(tab, {
      command: 'node.setValue',
      params: { graphId: tab.store.doc.root, nodeId: 'loader', inputId: 'ckpt_name',
        value: { ...node.values!.ckpt_name as object, name: 'a', virtualPath: 'checkpoints/a' } },
    })).ok
  })).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'loader')!
    return (node.node.values.ckpt_name as { name?: string } | undefined)?.name
  })).toBe('a')
  const fitting = await paintNode(page, 140)
  expect(fitting.nodeWidth).toBe(fitting.minimumWidth)
  expect(fitting.calls).toContain('a')
  expect(fitting.calls).toContain('ckpt name')
  await test.info().attach('asset-fitting-value-minimum-width', {
    body: await page.screenshot({ clip: fitting.clip, animations: 'disabled' }),
    contentType: 'image/png',
  })
})
