import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_EXECUTION_PROGRESS_PROOF_DIR']
if (proofDir !== undefined) mkdirSync(proofDir, { recursive: true })
const indicatorProofDir = process.env['DINKSTER_EXECUTING_NODE_PROOF_DIR']
if (indicatorProofDir !== undefined) mkdirSync(indicatorProofDir, { recursive: true })

const settlePaint = (page: Page): Promise<void> => page.evaluate(() =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))

test('whole-workflow and executing-node progress update from the same execution events', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  await waitForWorkspaceReady(page)

  const seed = await page.evaluate(async () => {
    const bridge = window.__dinksterTest!
    const diagnostics = (await bridge.app.openDocument(
      {
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'execution-progress', root: 'g0',
        graphs: { g0: {
          id: 'g0', name: 'root',
          nodes: {
            source: { id: 'source', type: 'dinkster.image.empty_image', values: { width: 64, height: 64, batch_size: 1, color: 0 } },
            resize1: { id: 'resize1', type: 'dinkster.image.resize', dynamic: { to: { selected: 'scale' } }, values: { 'to.scale': 1, 'details.method': 'nearest-exact' } },
            resize2: { id: 'resize2', type: 'dinkster.image.resize', dynamic: { to: { selected: 'scale' } }, values: { 'to.scale': 1, 'details.method': 'nearest-exact' } },
            preview: { id: 'preview', type: 'dinkster.utilities.preview', values: {} },
          },
          links: {
            l0: { id: 'l0', from: { node: 'source', port: 'IMAGE' }, to: { node: 'resize1', port: 'input' } },
            l1: { id: 'l1', from: { node: 'resize1', port: 'output' }, to: { node: 'resize2', port: 'input' } },
            l2: { id: 'l2', from: { node: 'resize2', port: 'output' }, to: { node: 'preview', port: 'input' } },
          },
          nets: {}, reroutes: {}, nextOrdinal: 7,
        } },
        view: { graphs: { g0: { nodes: {
          source: { position: { x: 80, y: 80 } }, resize1: { position: { x: 400, y: 80 } },
          resize2: { position: { x: 720, y: 80 } }, preview: { position: { x: 1040, y: 80 } },
        } } } },
      },
      'Progress proof',
    ))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    const tab = bridge.app.activeTab()!
    const nodeIds = Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)
    const connection = bridge.app.backends.get()[0]!.id
    const execution = { connection, prompt: 'progress-proof-run' }
    type Artifact = Parameters<typeof bridge.app.store.register>[1]
    const app = bridge.app as typeof bridge.app & {
      compilePreviews: { compileTabCached(candidate: typeof tab): { ok: true; artifact: Artifact } | { ok: false } | undefined }
    }
    const compiled = app.compilePreviews.compileTabCached(tab)
    if (compiled === undefined || !compiled.ok) throw new Error(`compile failed: ${JSON.stringify(compiled)}`)
    app.store.register(execution as never, compiled.artifact, Date.now())
    bridge.app.store.apply({ kind: 'started', execution, timestamp: Date.now() + 1 } as never)
    bridge.app.store.apply({
      kind: 'nodeStates', execution, timestamp: Date.now() + 2, snapshot: false,
      nodes: {
        [nodeIds[0]!]: { state: 'done' },
        [nodeIds[1]!]: { state: 'cached' },
        [nodeIds[2]!]: { state: 'running', value: 0.5, max: 20 },
      },
    } as never)
    return { execution, runningNode: nodeIds[2]! }
  })
  // A newly opened workflow is drawn, and framed, once its own workflow worker has built the scene.
  await expect.poll(() => page.evaluate((runningNode) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === runningNode), seed.runningNode)).toBe(true)
  await settlePaint(page)

  const workflowProgress = page.getByTestId('workflow-progress')
  await expect(workflowProgress).toHaveAttribute('aria-valuetext', '63%, 2 of 4 nodes')
  await expect(workflowProgress).toHaveAttribute('aria-valuenow', '0.625')
  // The progress bar sits 3 px under the Run bar, clear of its buttons' outlines, and the open list starts 3 px under the bar.
  const runBar = (await page.locator('.workflow-queue-buttons').boundingBox())!
  const progressBar = (await page.locator('.workflow-queue-line').boundingBox())!
  expect(progressBar.y).toBe(runBar.y + runBar.height + 3)
  expect(progressBar.height).toBe(4)
  expect(progressBar.x).toBe(runBar.x + 4)
  expect(progressBar.width).toBe(runBar.width - 8)
  await page.getByTestId('workflow-queue-toggle').click()
  const list = (await page.locator('.workflow-queue-popover').boundingBox())!
  expect(list.y).toBe(progressBar.y + progressBar.height + 3)
  await page.keyboard.press('Escape')
  await expect(page.locator('.workflow-queue-popover')).toHaveCount(0)
  const firstBitmap = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())

  const projections = await page.evaluate(async ({ execution, runningNode }) => {
    const { app, renderer } = window.__dinksterTest!
    const install = renderer!.setNodeStates
    const values: (number | undefined)[] = []
    renderer!.setNodeStates = function (states) {
      values.push(states[runningNode]?.value)
      install.call(this, states)
    }
    try {
      for (const value of [0.6, 0.8, 0.25]) {
        app.store.apply({
          kind: 'nodeStates', execution, timestamp: Date.now(), snapshot: false,
          nodes: { [runningNode]: { state: 'running', value, max: 20 } },
        } as never)
      }
      await new Promise(requestAnimationFrame)
      return values
    } finally {
      renderer!.setNodeStates = install
    }
  }, seed)
  expect(projections).toEqual([0.25])
  await settlePaint(page)
  await expect(workflowProgress).toHaveAttribute('aria-valuenow', '0.5625')
  const changedBitmap = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())
  expect(changedBitmap).not.toBe(firstBitmap)

  await page.evaluate(({ execution, runningNode }) => {
    window.__dinksterTest!.app.store.apply({
      kind: 'nodeStates', execution, timestamp: Date.now(), snapshot: false,
      nodes: { [runningNode]: { state: 'running', value: 0.63, max: 20 } },
    } as never)
  }, seed)
  await settlePaint(page)
  await expect(workflowProgress).toHaveAttribute('aria-valuenow', '0.6575')
  if (proofDir !== undefined) {
    await page.screenshot({
      path: join(proofDir, 'workflow-and-node-progress.png'),
      animations: 'disabled',
      fullPage: true,
    })
  }

  const animatedFrame = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())
  await page.waitForTimeout(160)
  const nextAnimatedFrame = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())
  expect(nextAnimatedFrame).not.toBe(animatedFrame)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await settlePaint(page)
  const reducedMotionFrame = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())
  await page.waitForTimeout(160)
  const nextReducedMotionFrame = await page.getByTestId('graph-canvas').evaluate((canvas) =>
    (canvas as HTMLCanvasElement).toDataURL())
  expect(nextReducedMotionFrame).toBe(reducedMotionFrame)
  if (indicatorProofDir !== undefined) {
    await page.screenshot({
      path: join(indicatorProofDir, 'executing-node-static-glow-reduced-motion.png'),
      fullPage: true,
    })
  }

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await settlePaint(page)
  if (indicatorProofDir !== undefined) {
    await page.screenshot({
      path: join(indicatorProofDir, 'executing-node-flowing-glow.png'),
      fullPage: true,
    })
  }
})
