import { writeFile } from 'node:fs/promises'
import {
  expect,
  nativeTest as test,
  waitForWorkspaceReady,
} from './fixtures.js'

test.use({
  video: { mode: 'on', size: { width: 1440, height: 1000 } },
  viewport: { width: 1440, height: 1000 },
  launchOptions: {
    slowMo: process.env['DINKSTER_RECORD_REVIEW'] === '1' ? 300 : 0,
  },
})

test('temporary wire inspection and comparison leave the saved workflow byte-identical', async ({
  page,
}, info) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const nodes: Record<string, unknown> = {}
    const links: Record<string, unknown> = {}
    for (const [index, id] of ['a', 'b', 'number', 'text'].entries()) {
      let type =
        id === 'number'
          ? 'dinkster.utilities.primitive_float'
          : 'dinkster.utilities.primitive_string'
      let values: unknown = {
        value:
          id === 'number' ? 0.375 : 'Inspect a wire, keep the workflow clean.',
      }
      let port = id === 'number' ? 'FLOAT' : 'STRING'
      if (index < 2) {
        const canvas = document.createElement('canvas')
        canvas.width = 480
        canvas.height = 288
        const context = canvas.getContext('2d')!
        context.fillStyle = '#193342'
        context.fillRect(0, 0, 480, 288)
        context.fillStyle = index === 0 ? '#32e6c5' : '#ffae65'
        context.beginPath()
        context.arc(index === 0 ? 170 : 280, 144, 92, 0, Math.PI * 2)
        context.fill()
        const blob = await new Promise<Blob>((resolve) =>
          canvas.toBlob((blob) => resolve(blob!), 'image/png'),
        )
        const response = await fetch(
          `/api/assets/media?scope=local&kind=media/image&name=wire-${id}.png&project=default`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: blob,
          },
        )
        if (!response.ok) throw new Error(`Image upload: ${response.status}`)
        type = 'dinkster.image.load_image'
        values = { image: (await response.json()).asset }
        port = 'images'
      }
      nodes[id] = { id, type, title: `Source ${id.toUpperCase()}`, values }
      nodes[`${id}Sink`] = {
        id: `${id}Sink`,
        type: 'dinkster.utilities.preview',
        title: `Inspect ${id.toUpperCase()}`,
        values: {},
      }
      links[`wire-${id}`] = {
        id: `wire-${id}`,
        from: { node: id, port },
        to: { node: `${id}Sink`, port: 'input' },
      }
    }
    const diagnostics = await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'temporary-wire-review',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'Wire inspection',
            nodes,
            links,
            nets: {},
            reroutes: {},
            nextOrdinal: 10,
          },
        },
        view: {
          graphs: {
            g0: {
              nodes: Object.fromEntries(
                ['a', 'b', 'number', 'text'].flatMap((id, index) => [
                  [
                    id,
                    {
                      position: { x: 40, y: [40, 450, 860, 1060][index] },
                      size: { width: 280, height: index < 2 ? 400 : 160 },
                    },
                  ],
                  [
                    `${id}Sink`,
                    {
                      position: { x: 660, y: [40, 450, 860, 1060][index] },
                      size: { width: 280, height: 160 },
                    },
                  ],
                ]),
              ),
            },
          },
        },
      } as never,
      'Wire inspection prototype',
    )
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    await app.enableWorkspaceAuthority()
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.65 })
    await app.queueSelection(app.activeTab()!, [
      'aSink',
      'bSink',
      'numberSink',
      'textSink',
    ])
  })
  await expect(
    page.getByTestId('execution-row').first().locator('.execution-status'),
  ).toHaveText('Completed', { timeout: 60_000 })
  const saved = () =>
    page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
      return JSON.stringify(app.exportDocument(app.activeTab()!.id))
    })
  // The run's ordinary preview layout and asset observations settle before inspection begins.
  await expect
    .poll(async () => {
      const document = JSON.parse(await saved()!)
      return (
        ['a', 'aSink', 'b', 'bSink'].every(
          (id) => document.view.graphs.g0.nodes[id].previewHeight > 0,
        ) &&
        document.meta?.ext?.['dinkster.assetLocations']?.observations.length ===
          2
      )
    })
    .toBe(true)
  const before = await saved()
  const runCount = await page.evaluate(
    () => window.__dinksterTest!.app.store.executions.get().size,
  )
  const openWire = async (id: string) => {
    const point = await page.evaluate((id) => {
      const renderer = window.__dinksterTest!.renderer!
      const link = renderer
        .getScene()
        .links.find((link) => link.id === `wire-${id}`)!
      const viewport = renderer.getViewport()
      const rect = document
        .querySelector('[data-testid=graph-canvas]')!
        .getBoundingClientRect()
      return {
        x: rect.left + ((link.x1 + link.x2) / 2) * viewport.scale + viewport.x,
        y: rect.top + ((link.y1 + link.y2) / 2) * viewport.scale + viewport.y,
      }
    }, id)
    await page.mouse.click(point.x, point.y)
    await expect(page.getByTestId('link-double-click-menu')).toBeVisible()
  }
  const dialog = page.getByTestId('temporary-wire-viewer')
  const picture = dialog.locator('canvas.node-image-compare')
  const capture = async (name: string) => {
    await page.screenshot({ path: info.outputPath(`${name}.png`) })
    expect(await saved()).toBe(before)
    expect(
      await page.evaluate(
        () => window.__dinksterTest!.app.store.executions.get().size,
      ),
    ).toBe(runCount)
  }
  await openWire('a')
  await expect(
    page.getByRole('button', { name: 'Preview last-run value' }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByTestId('settings-button').click()
  const settings = page.getByRole('region', { name: 'Settings', exact: true })
  await settings
    .getByRole('link', { name: 'Experimental', exact: true })
    .click()
  const toggle = settings.getByRole('switch', {
    name: 'Temporary wire viewers (preview)',
    exact: true,
  })
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await expect(toggle).toBeChecked()
  await capture('settings-enabled')
  await page
    .getByRole('button', { name: 'Close Settings', exact: true })
    .click()
  await openWire('a')
  await page.getByRole('button', { name: 'Preview last-run value' }).click()
  await expect(picture).toHaveAttribute('data-images', '1')
  await expect(dialog).toHaveRole('region')
  await expect(page.locator(':modal')).toHaveCount(0)
  await capture('image-wire')
  const viewport = await page.evaluate(() =>
    window.__dinksterTest!.renderer!.getViewport(),
  )
  const canvas = await page.getByTestId('graph-canvas').boundingBox()
  await page.mouse.move(
    canvas!.x + canvas!.width - 60,
    canvas!.y + canvas!.height - 60,
  )
  await page.mouse.wheel(0, -120)
  await expect
    .poll(() =>
      page.evaluate(() => window.__dinksterTest!.renderer!.getViewport().scale),
    )
    .not.toBe(viewport.scale)
  await expect(dialog).toBeVisible()
  await capture('canvas-interactive')
  await page.evaluate(
    (viewport) => window.__dinksterTest!.renderer!.setViewport(viewport),
    viewport,
  )
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  for (const [id, expected] of [
    ['number', '0.375'],
    ['text', 'Inspect a wire, keep the workflow clean.'],
  ]) {
    await openWire(id!)
    await page.getByRole('button', { name: 'Preview last-run value' }).click()
    await expect(dialog.locator('pre')).toHaveText(expected!)
    await capture(`${id}-wire`)
    if (id === 'text') {
      await page.mouse.click(canvas!.x + canvas!.width - 60, canvas!.y + 200)
    } else await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
  }
  await openWire('a')
  await page.getByRole('button', { name: 'Preview last-run value' }).click()
  await expect(picture).toHaveAttribute('data-images', '1')
  await dialog
    .getByRole('button', { name: 'Keep as A and choose another wire' })
    .click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByTestId('temporary-wire-a')).toContainText(
    'A: Inspect A / input',
  )
  await capture('wire-a-selected')
  await openWire('b')
  await expect(page.getByTestId('temporary-wire-a')).toBeVisible()
  await capture('choosing-wire-b')
  await page.getByRole('button', { name: 'Compare with wire A' }).click()
  await expect(picture).toHaveAttribute('data-images', '2')
  await expect
    .poll(() =>
      picture.evaluate((element) => {
        const canvas = element as HTMLCanvasElement
        const context = canvas.getContext('2d')!
        return [0.35, 0.65].map((x) => [
          ...context.getImageData(
            Math.round(canvas.width * x),
            Math.round(canvas.height / 2),
            1,
            1,
          ).data,
        ])
      }),
    )
    .toEqual([
      [50, 230, 197, 255],
      [255, 174, 101, 255],
    ])
  for (const [divider, expected] of [
    [0, [255, 174, 101, 255]],
    [100, [50, 230, 197, 255]],
  ] as const) {
    await dialog.getByRole('button', { name: /^wipe divider \(%\):/ }).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type(String(divider))
    await page.keyboard.press('Enter')
    await expect
      .poll(() =>
        picture.evaluate((element) => {
          const canvas = element as HTMLCanvasElement
          return [
            ...canvas
              .getContext('2d')!
              .getImageData(
                Math.round(canvas.width / 2),
                Math.round(canvas.height / 2),
                1,
                1,
              ).data,
          ]
        }),
      )
      .toEqual(expected)
    expect(await saved()).toBe(before)
  }
  await dialog.getByRole('button', { name: /^wipe divider \(%\):/ }).click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('50')
  await page.keyboard.press('Enter')
  await capture('compare-wires')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByTestId('temporary-wire-a')).toHaveCount(0)
  await capture('closed-viewer')
  await writeFile(info.outputPath('workflow-before.json'), before)
  await writeFile(info.outputPath('workflow-after.json'), await saved())
  await openWire('number')
  await page.getByRole('button', { name: 'Preview last-run value' }).click()
  await expect(dialog.locator('pre')).toHaveText('0.375')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, {
      command: 'node.setValue',
      params: {
        graphId: 'g0',
        nodeId: 'number',
        inputId: 'value',
        value: 0.625,
      },
    })
  })
  await expect(dialog).not.toBeVisible()
  expect(await saved()).not.toBe(before)
  await page.getByTestId('settings-button').click()
  await settings
    .getByRole('link', { name: 'Experimental', exact: true })
    .click()
  await toggle.uncheck()
  await page
    .getByRole('button', { name: 'Close Settings', exact: true })
    .click()
  await openWire('number')
  await expect(
    page.getByRole('button', { name: 'Preview last-run value' }),
  ).toHaveCount(0)
})
