import { readFileSync } from 'node:fs'
import { expect, nativeTest as base, holdDisplayedScene, mockProjectPacks, unfoldNodeEditor, waitForWorkspaceReady, type Page } from './fixtures.js'
import { waitForProductFonts } from '../visual.js'

const test = base.extend<{ widgetDocument: boolean }>({ widgetDocument: [true, { option: true }] })

const catalogTest = test.extend({ widgetDocument: false })

catalogTest('file rows keep their names whole beside shortened stored and wired filenames', async ({ page }) => {
  await page.addInitScript(() => {
    const words: string[] = []
    ;(window as any).paintedFileNames = words
    for (const context of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
      const fillText = context.prototype.fillText
      context.prototype.fillText = function (text, x, y, maxWidth) {
        if (/^(image|file|audio|ima\.\.\.|fil\.\.\.|aud\.\.\.)$/.test(text)) words.push(text)
        fillText.call(this, text, x, y, maxWidth)
      }
    }
  })
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'file-row-names', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/assets/blake3%3A*', (route) => route.fulfill({ contentType: 'image/jpeg',
    body: readFileSync(new URL('../../ui/gallery/public/templates/teapot.jpg', import.meta.url)) }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await waitForProductFonts(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const fields = ['image', 'file', 'audio']
    app.registerSchemas(fields.map((field) => ({
      type: `FileRow-${field}`, displayName: field, category: 'test', source: 'v3' as const, isOutputNode: false,
      body: [{ kind: 'input' as const, id: field, type: { kind: 'concrete' as const, name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', kind: `media/${field === 'file' ? 'video' : field}`, options: {} } }],
    })))
    const file = (field: string, dormant: boolean) => ({ digest: `blake3:${(dormant ? 'b' : 'a').repeat(64)}`,
      name: field === 'image' ? 'wwwwww.jpg' : `${'long-file-name-'.repeat(6)}.${field === 'file' ? 'webm' : 'wav'}`,
      size: 42, mediaType: field === 'image' ? 'image/jpeg' : field === 'file' ? 'video/webm' : 'audio/wav',
      virtualPath: `mounts/pictures/${field}-${dormant ? 'dormant' : 'chosen'}` })
    const nodes = Object.fromEntries(fields.flatMap((field) => [false, true].map((wired) => {
      const id = `${field}-${wired ? 'wired' : 'stored'}`
      return [id, { id, type: `FileRow-${field}`, values: { [field]: file(field, wired) } }]
    })))
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'file-row-names', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'File names', nodes, links: Object.fromEntries(fields.map((field) =>
        [field, { id: field, from: { node: `${field}-stored`, tap: field }, to: { node: `${field}-wired`, port: field } }])),
      nets: {}, reroutes: {}, nextOrdinal: 6 } },
      view: { graphs: { g0: { nodes: Object.fromEntries(fields.flatMap((field, index) => [false, true].map((wired) =>
        [`${field}-${wired ? 'wired' : 'stored'}`, { position: { x: wired ? 400 : 40, y: 80 + index * 180 },
          size: { width: [198, 296, 240][index]!, height: 100 } }]))) } } },
    }, 'File row names')
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => ['image', 'file', 'audio'].every((field) => {
    const companion = (window.__dinksterTest!.renderer as any).fieldCompanion(`${field}-wired`, field)
    return companion?.value !== null && typeof companion?.value === 'object'
  }))).toBe(true)
  for (let count = 3; count <= 15; count++) {
    const name = `${'w'.repeat(count)}.jpg`
    await page.evaluate((name) => {
      const store = window.__dinksterTest!.app.activeTab()!.store
      const value = store.doc.graphs['g0']!.nodes['image-stored']!.values['image'] as Record<string, string | number>
      store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'image-stored', inputId: 'image', value: { ...value, name } } })
    }, name)
    await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer as any)
      .fieldCompanion('image-wired', 'image')?.value?.name)).toBe(name)
    await page.screenshot()
  }
  const words = await page.evaluate(() => (window as any).paintedFileNames as string[])
  for (const name of ['image', 'file', 'audio']) expect(words).toContain(name)
  expect(words.filter((word) => word.endsWith('...'))).toEqual([])
})

catalogTest('file rows and previews follow two wires and source changes, and unwiring restores dormant files', async ({ page }) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'file-row-chain', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/assets/blake3%3A*', (route) => {
    const digit = decodeURIComponent(new URL(route.request().url()).pathname).split(':')[1]?.[0]
    const picture = digit === 'a' ? 'teapot' : digit === 'b' || digit === 'd' ? 'valley' : 'diner'
    return route.fulfill({ contentType: 'image/jpeg',
      body: readFileSync(new URL(`../../ui/gallery/public/templates/${picture}.jpg`, import.meta.url)) })
  })
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FileRow', displayName: 'File row', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: { kind: 'media/image' } } },
        { kind: 'input', id: 'name', type: { kind: 'concrete', name: 'STRING' }, optional: false,
          widget: { widgetType: 'STRING', options: {}, default: '' } },
        { kind: 'output', id: 'pixels', type: { kind: 'concrete', name: 'ASSET' } },
        { kind: 'output', id: 'picture', type: { kind: 'concrete', name: 'IMAGE' }, preview: true,
          represents: { input: 'file', rendition: 'decoded-image-rgb' } },
      ],
    }])
    const file = (name: string, hex: string) => ({ digest: `blake3:${hex.repeat(64)}`, name,
      size: 42, mediaType: 'image/png', virtualPath: `mounts/pictures/${name}` })
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'file-row-chain', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Files', nodes: {
        source: { id: 'source', type: 'FileRow', values: { file: file('chosen.png', 'a') } },
        middle: { id: 'middle', type: 'FileRow', values: { file: file('middle.png', 'b') } },
        target: { id: 'target', type: 'FileRow', values: { file: file('target.png', 'c') } },
        ordinary: { id: 'ordinary', type: 'FileRow', values: { file: file('ordinary.png', 'd') } },
      }, links: {
        first: { id: 'first', from: { node: 'source', tap: 'file' }, to: { node: 'middle', port: 'file' } },
        second: { id: 'second', from: { node: 'middle', tap: 'file' }, to: { node: 'target', port: 'file' } },
        pixels: { id: 'pixels', from: { node: 'source', port: 'pixels' }, to: { node: 'ordinary', port: 'file' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: Object.fromEntries(['source', 'middle', 'target', 'ordinary']
        .map((id, index) => [id, { position: { x: 40 + index * 320, y: 100 }, previewFolded: id === 'source' }])) } } },
    }, 'Wired files')
  })
  const fields = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    return ['middle', 'target', 'ordinary'].map((id) => {
      const node = renderer.getScene().nodes.find((node) => node.id === id)
      const row = node?.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'file')
      if (!node || !row || row.kind !== 'widget') return null
      const state = (renderer as any).widgetPaintState(node, row)
      return { stored: state.value, arriving: state.companion?.value, connected: state.connected }
    })
  })
  const file = (name: string, hex: string) => ({ digest: `blake3:${hex.repeat(64)}`, name,
    size: 42, mediaType: 'image/png', virtualPath: `mounts/pictures/${name}` })
  const expected = (arriving: ReturnType<typeof file>) => [
    { stored: file('middle.png', 'b'), arriving, connected: true },
    { stored: file('target.png', 'c'), arriving, connected: true },
    { stored: file('ordinary.png', 'd'), arriving: undefined, connected: true },
  ]
  const pictures = () => page.evaluate(() => {
    const previews = window.__dinksterTest!.renderer!.getNodePreviews()
    return ['source', 'middle', 'target', 'ordinary'].map((id) => {
      const preview = previews[id]
      if (!preview?.image || preview.status) return null
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      canvas.getContext('2d')!.drawImage(preview.image, 0, 0, 32, 32)
      return canvas.toDataURL()
    })
  })
  await expect.poll(fields).toEqual(expected(file('chosen.png', 'a')))
  await expect.poll(async () => {
    const [source, middle, target, ordinary] = await pictures()
    return source !== null && source === middle && source === target && ordinary === null
  }).toBe(true)
  const initial = (await pictures())[0]
  // Paint even short worker waits. The empty sibling shares a source with
  // the edited target, but its preview never needs to load again.
  const flashes = await page.evaluate(async () => {
    const { app, renderer } = window.__dinksterTest!
    const tab = app.activeTab()!
    await app.settleWorkflow(tab)
    const canvas = renderer as unknown as { setScenePending(pending: boolean): void; renderNow(): void }
    const loading: string[] = []
    const pending = canvas.setScenePending
    canvas.setScenePending = value => {
      pending.call(canvas, value)
      canvas.renderNow()
    }
    const restore = [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D].map(context => {
      const paint = context.prototype.fillText
      context.prototype.fillText = function (text, ...rest) {
        if (text === 'loading...') loading.push(text)
        paint.call(this, text, ...rest)
      }
      return () => { context.prototype.fillText = paint }
    })
    for (const folded of [false, true]) {
      await tab.store.dispatch({ command: 'view.setPreviewFolded', params: { graphId: 'g0', nodeId: 'source', folded } })
      await app.settleWorkflow(tab)
    }
    const renamed = await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'target', inputId: 'name', value: 'new filename',
    } })
    if (!renamed.ok) throw Error(JSON.stringify(renamed.diagnostics))
    await app.settleWorkflow(tab)
    const added = await app.dispatchEditTo(tab, { command: 'node.add', params: {
      graphId: 'g0', type: 'FileRow', values: {}, position: { x: 5000, y: 5000 },
    } })
    if (!added.ok) throw Error(JSON.stringify(added.diagnostics))
    await app.settleWorkflow(tab)
    tab.store.undo()
    await app.settleWorkflow(tab)
    canvas.setScenePending = pending
    for (const reset of restore) reset()
    return loading
  })
  expect(flashes).toEqual([])
  await page.evaluate((value) => window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'node.setValue',
    params: { graphId: 'g0', nodeId: 'source', inputId: 'file', value },
  }), file('changed.png', 'e'))
  await expect.poll(fields).toEqual(expected(file('changed.png', 'e')))
  await expect.poll(async () => {
    const [source, middle, target] = await pictures()
    return source !== null && source !== initial && source === middle && source === target
  }).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'link.disconnect',
    params: { graphId: 'g0', linkId: 'first' },
  }))
  await expect.poll(fields).toEqual([
    { stored: file('middle.png', 'b'), arriving: undefined, connected: false },
    { stored: file('target.png', 'c'), arriving: file('middle.png', 'b'), connected: true },
    { stored: file('ordinary.png', 'd'), arriving: undefined, connected: true },
  ])
  await expect.poll(async () => {
    const [source, middle, target] = await pictures()
    return middle !== null && middle !== source && middle === target
  }).toBe(true)
})

catalogTest('a value preview follows every drag and resize frame, including release', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'preview-attachment', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'preview', displayName: 'Preview', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'input', type: { kind: 'variable', templateId: 'shown' } },
        { kind: 'output', id: 'output', type: { kind: 'variable', templateId: 'shown' }, preview: true },
      ],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-attachment', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: { preview: { id: 'preview', type: 'preview', values: { input: 'A preview value\nwith another line' } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { preview: { position: { x: 120, y: 100 } } } } } },
    }, 'Preview attachment')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(`compile failed: ${JSON.stringify(compiled?.diagnostics)}`)
    const execution = { connection: compiled.artifact.connection, prompt: 'preview-attachment' }
    app.store.register(execution, compiled.artifact, Date.now())
    app.store.apply({ kind: 'started', execution, timestamp: Date.now() })
    app.store.apply({ kind: 'nodeStates', execution, timestamp: Date.now(),
      nodes: { preview: { state: 'done', outputs: { output: { typeId: 'STRING', value: 'A preview value\nwith another line' } } } },
    })
    app.store.apply({ kind: 'completed', execution, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const preview = page.locator('.node-value-overlay[data-node-id="preview"]')
  await expect(preview).toBeVisible()
  await waitForProductFonts(page)
  for (const resize of [false, true]) {
    const point = await page.evaluate((resize) => {
      const r = window.__dinksterTest!.renderer!, n = r.getScene().nodes[0]!, vp = r.getViewport()
      const c = document.querySelector('canvas.graph-canvas')!.getBoundingClientRect()
      return { x: c.left + vp.x + (n.x + (resize ? n.layout.width : n.layout.width / 2)) * vp.scale,
        y: c.top + vp.y + (n.y + (resize ? n.layout.height : 12)) * vp.scale,
        initial: resize ? n.layout.width : n.x }
    }, resize)
    await page.evaluate(({ point, resize }) => {
      const target = document.querySelector('.node-value-overlay[data-node-id="preview"]')!
      const initial = target.getBoundingClientRect()
      const probe = document.createElement('div')
      probe.setAttribute('data-testid', 'attachment-probe')
      probe.style.cssText = 'position:fixed;width:1px;height:1px;pointer-events:none;opacity:0'
      probe.dataset.frames = '0'; probe.dataset.error = '0'
      document.body.append(probe)
      let dx = 0, dy = 0, moving = false, flip = false
      const down = () => { moving = true }
      const up = () => { moving = false }
      const move = (event: PointerEvent) => {
        if (moving) { dx = event.clientX - point.x; dy = event.clientY - point.y }
      }
      window.addEventListener('pointerdown', down)
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      const observer = new ResizeObserver(() => {
        if (probe.dataset.stop === 'true') return
        const actual = target.getBoundingClientRect()
        const expected = resize
          ? [initial.x, initial.y, initial.width + dx, initial.height + dy]
          : [initial.x + dx, initial.y + dy, initial.width, initial.height]
        const error = Math.max(...[actual.x, actual.y, actual.width, actual.height].map((value, i) => Math.abs(value - expected[i]!)))
        probe.dataset.error = String(Math.max(Number(probe.dataset.error), Math.round(error)))
        probe.dataset.frames = String(Number(probe.dataset.frames) + 1)
      })
      observer.observe(probe)
      const tick = () => {
        if (probe.dataset.stop === 'true') {
          observer.disconnect()
          window.removeEventListener('pointerdown', down)
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          probe.remove()
          return
        }
        flip = !flip; probe.style.width = flip ? '2px' : '1px'
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, { point, resize })
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(point.x + step * 9, point.y + step * 6)
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    }
    await page.mouse.up()
    await expect.poll(() => page.evaluate((resize) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes[0]!
      return resize ? node.layout.width : node.x
    }, resize)).toBe(resize ? Math.round(point.initial + 72) : point.initial + 72)
    const probe = page.getByTestId('attachment-probe')
    expect(Number(await probe.getAttribute('data-frames'))).toBeGreaterThan(8)
    await expect(probe).toHaveAttribute('data-error', '0')
    await probe.evaluate((element) => { (element as HTMLElement).dataset.stop = 'true' })
    await expect(probe).toHaveCount(0)
  }
})

catalogTest('empty Crop and Trim picture spaces keep their height across populated documents', async ({ page }) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'editor-measurements', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    window.__dinksterTest!.app.registerSchemas(['CROP', 'TRIM'].map((widgetType) => ({
      type: widgetType, displayName: widgetType, category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'input', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
        { kind: 'editor', id: 'picture', widget: { widgetType, options: { unfolded: true }, reads: { input: 'input' } } },
      ],
    })))
  })
  const heights = () => page.locator('.dinkster-canvas-editor').evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height))
  let first: number[] = []
  const tabs: string[] = []
  for (let index = 0; index < 3; index += 1) {
    tabs.push(await page.evaluate(async (index) => {
      const app = window.__dinksterTest!.app
      await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: `editor-measurements-${index}`, root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Picture spaces', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
          nodes: { crop: { id: 'crop', type: 'CROP', values: {} }, trim: { id: 'trim', type: 'TRIM', values: {} } } } },
        view: { graphs: { g0: { nodes: { crop: { position: { x: 50, y: 50 } }, trim: { position: { x: 450, y: 50 } } } } } },
      }, `Picture spaces ${index}`)
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
      return app.activeTab()!.id
    }, index))
    await expect(page.locator('.dinkster-canvas-editor')).toHaveCount(2)
    await expect(page.locator('.dinkster-canvas-editor-controls')).toHaveText(['', ''])
    if (index === 0) {
      await expect.poll(() => page.locator('.dinkster-canvas-editor').evaluateAll((elements) => elements.map((element) => {
        const controls = element.querySelector('.dinkster-canvas-editor-controls')!
        return controls.getBoundingClientRect().bottom + parseFloat(getComputedStyle(element).paddingBottom)
          === element.getBoundingClientRect().bottom
      }))).toEqual([true, true])
      first = await heights()
    } else await expect.poll(heights).toEqual(first)
  }
  for (const id of tabs) {
    await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), id)
    await expect.poll(heights).toEqual(first)
  }
})

catalogTest('secret rows save and remove through the selected connection without changing the workflow', async ({ page }, testInfo) => {
  let source: 'account' | 'deployment' | null = null
  let principal = 'account-a'
  const writes: string[] = []
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'secret-editor-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/projects/default', (route) => route.fulfill({ json: { project: {
    id: 'default', name: 'Default', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    environment: null, accountProject: null,
  } } }))
  await page.route('/api/projects/default/needs', (route) => route.fulfill({ json: { packs: [], installed: [], extra: [], unknown: [] } }))
  await page.route('/api/account', (route) => route.fulfill({ json: {
    available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: true,
    profile: null, signIn: { state: 'idle' }, principalRevision: principal,
  } }))
  await page.route('/api/secrets', (route) => route.fulfill({ json: {
    names: ['caption-service', 'caption-service-work', 'image-host'], canManageDeployment: false,
  } }))
  await page.route('/api/secrets/caption-service*', (route) => {
    const request = route.request()
    if (new URL(request.url()).pathname.endsWith('/caption-service-work')) {
      expect(request.method()).toBe('GET')
      return route.fulfill({ json: { name: 'caption-service-work', set: true, source: 'account', fallback: false, canManageDeployment: false } })
    }
    if (request.method() === 'PUT') {
      expect(request.postDataJSON()).toEqual({ value: 'synthetic-editor-credential', scope: 'account' })
      writes.push('save')
      source = 'account'
    } else if (request.method() === 'DELETE') {
      expect(new URL(request.url()).searchParams.get('scope')).toBe('account')
      writes.push('remove')
      source = 'deployment'
    }
    return route.fulfill({ json: { name: new URL(request.url()).pathname.split('/').at(-1), set: source !== null, source,
      fallback: source === 'account', canManageDeployment: false } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.backends.get()[0]!.connection.api.identity.account()
    app.registerSchemas([{
      type: 'SecretCaption', displayName: 'Caption image', source: 'v3', category: 'test', isOutputNode: false,
      body: [{ kind: 'section', id: 'access', displayName: 'Access', rows: [
        { kind: 'input', id: 'credential', displayName: 'Caption service', type: { kind: 'concrete', name: 'STRING' },
          secret: true, socketless: true, optional: false,
          widget: { widgetType: 'SECRET', options: {}, default: 'caption-service' } },
      ] }],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'secret-editor', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Caption', nextOrdinal: 2,
        nodes: { caption: { id: 'caption', type: 'SecretCaption', values: { credential: 'caption-service' } } },
        links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { caption: { position: { x: 100, y: 100 }, size: { width: 450, height: 0 } } } } } },
    }, 'Secret caption')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'caption'))
  const graph = (await activeDoc(page)).graphs
  await page.getByRole('tab', { name: /^Problems/ }).click()
  const missing = page.getByTestId('problems-panel').getByTestId('problem-box-line').filter({ hasText: 'Secret "caption-service" is not set.' })
  await expect(missing).toContainText('Secret "caption-service" is not set.')
  await missing.locator('.problem-box-text').click()
  const box = page.getByTestId('problem-box')
  await expect(box.getByRole('button', { name: 'Set secret', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('secret-required-before-save.png') })
  await box.getByRole('button', { name: 'Set secret', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await missing.getByRole('button', { name: 'Set secret', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  await expect(dialog.getByRole('combobox', { name: 'Name', exact: true })).toHaveValue('caption-service')
  await expect(dialog.getByLabel('Secret value', { exact: true })).toBeFocused()
  await expect(dialog.getByRole('combobox', { name: 'Scope', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Remove secret', exact: true })).toHaveCount(0)
  await dialog.getByLabel('Secret value', { exact: true }).fill('synthetic-editor-credential')
  await dialog.getByRole('button', { name: 'Save secret', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(missing).toHaveCount(0)
  expect(writes).toEqual(['save'])
  expect((await activeDoc(page)).graphs).toEqual(graph)
  await page.screenshot({ path: testInfo.outputPath('secret-set-editor.png') })
  const rejectSecret = async () => {
    await expect.poll(() => page.evaluate(() => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      return (app.compilePreviews as typeof app.compilePreviews & {
        compileTabCached(candidate: typeof tab): { ok: boolean } | undefined
      }).compileTabCached(tab)?.ok
    })).toBe(true)
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      type Artifact = Parameters<typeof app.store.register>[1]
      const compiled = (app.compilePreviews as typeof app.compilePreviews & {
        compileTabCached(candidate: typeof tab): { ok: true; artifact: Artifact } | { ok: false } | undefined
      }).compileTabCached(tab)
      if (compiled === undefined || !compiled.ok) throw new Error('Secret fixture did not compile')
      const execution = { connection: app.backends.get()[0]!.id, prompt: `rejected-secret-${Date.now()}` }
      app.store.register(execution, compiled.artifact)
      app.store.apply({ kind: 'error', execution, runtimeNodeId: 'caption', timestamp: Date.now(),
        detail: { exceptionType: 'execution', exceptionMessage: 'The service refused this secret.', traceback: [],
          hints: [{ code: 'secret-rejected', message: 'The service refused this secret.', inputId: 'credential' }] },
      } as never)
    })
    const group = page.getByTestId('problems-panel').locator('[data-group="run"] details')
    await expect(group).toBeVisible()
    if (await group.getAttribute('open') === null) await group.locator('summary').click()
  }
  await rejectSecret()
  const rejected = page.getByTestId('problems-panel').getByTestId('problem-box-line').filter({ hasText: 'The service refused the secret "caption-service".' })
  await expect(rejected).toBeVisible()
  await rejected.locator('.problem-box-text').click()
  await expect(box.getByRole('button', { name: 'Replace secret', exact: true })).toBeVisible()
  await expect(missing).toHaveCount(0)
  expect(source).toBe('account')
  await page.screenshot({ path: testInfo.outputPath('secret-refused-editor.png') })
  const minimize = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'caption')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + 14) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }
  })
  await page.keyboard.press('Escape')
  await page.mouse.click(minimize.x, minimize.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'caption')!.layout.minimized)).toBe(true)
  await expect(missing).toHaveCount(0)
  await rejected.locator('.problem-box-text').click()
  await expect(box.getByRole('button', { name: 'Replace secret', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('secret-refused-minimized.png') })
  await box.getByRole('button', { name: 'Replace secret', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  await expect(dialog.getByRole('combobox', { name: 'Name', exact: true })).toHaveValue('caption-service')
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: 'Remove secret', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  const section = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'caption')!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'section')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.click(section.x, section.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'caption')!.layout.rows.some((row) => row.kind === 'widget'))).toBe(false)
  await expect(missing).toHaveCount(0)
  await rejected.locator('.problem-box-text').click()
  await expect(box.getByRole('button', { name: 'Replace secret', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('secret-refused-folded.png') })
  await box.getByRole('button', { name: 'Replace secret', exact: true }).click()
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('combobox', { name: 'Name', exact: true })).toHaveValue('caption-service')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await rejected.getByRole('button', { name: 'Replace secret', exact: true }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(writes).toEqual(['save'])
  expect((await activeDoc(page)).graphs).toEqual(graph)
  let point = await nodeRowPoint(page, 'caption', 'credential')
  await page.mouse.click(point.x, point.y)
  dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await dialog.getByRole('button', { name: 'Remove secret', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Remove your value for "caption-service"?', exact: true })
  await expect(dialog).toContainText('Runs will use the deployment value instead.')
  expect(writes).toEqual(['save'])
  await page.screenshot({ path: testInfo.outputPath('secret-remove-editor.png') })
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['save', 'remove'])
  expect((await activeDoc(page)).graphs).toEqual(graph)
  point = await nodeRowPoint(page, 'caption', 'credential')
  await page.mouse.click(point.x, point.y)
  dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  await expect(dialog.getByRole('button', { name: 'Remove secret', exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await dialog.getByLabel('Secret value', { exact: true }).fill('unsaved-account-a-credential')
  source = null
  principal = 'account-b'
  await page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.connection.api.identity.account())
  await expect(dialog).toHaveCount(0)
  await expect(missing).toContainText('Secret "caption-service" is not set.')
  expect(writes).toEqual(['save', 'remove'])
  expect((await activeDoc(page)).graphs).toEqual(graph)
  point = await nodeRowPoint(page, 'caption', 'credential')
  await page.mouse.click(point.x, point.y)
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: 'Remove secret', exact: true })).toHaveCount(0)
  await dialog.getByRole('combobox', { name: 'Name', exact: true }).click()
  await page.getByRole('option', { name: 'caption-service-work', exact: true }).click()
  await expect(dialog.getByLabel('Secret value', { exact: true })).toHaveAttribute('placeholder', 'Leave empty to keep the saved value')
  await dialog.getByRole('button', { name: 'Use secret', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['save', 'remove'])
  expect((await activeDoc(page)).graphs.g0!.nodes.caption!.values.credential).toBe('caption-service-work')
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect((await activeDoc(page)).graphs).toEqual(graph)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'UnnamedSecret', displayName: 'Unnamed secret', source: 'v3', category: 'test', isOutputNode: false,
      body: [{ kind: 'input', id: 'credential', displayName: 'Caption service', type: { kind: 'concrete', name: 'STRING' },
        secret: true, socketless: true, optional: false,
        widget: { widgetType: 'SECRET', options: {} } }],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'unnamed-secret', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Caption', nextOrdinal: 2,
        nodes: { caption: { id: 'caption', type: 'UnnamedSecret', values: {} } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { caption: { position: { x: 100, y: 100 }, size: { width: 450, height: 0 } } } } } },
    }, 'Unnamed secret')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const unnamedGraph = (await activeDoc(page)).graphs
  const unnamedMissing = page.getByTestId('problems-panel').getByTestId('problem-box-line').filter({ hasText: 'No secret is chosen.' })
  await expect(unnamedMissing).toContainText('No secret is chosen.')
  await unnamedMissing.locator('.problem-box-text').click()
  await expect(box.getByTestId('problem-box-line').locator('.problem-box-row')).toHaveText('Caption service')
  await expect(box.getByTestId('problem-box-line').locator('.problem-box-message')).toHaveText('No secret is chosen.')
  await page.screenshot({ path: testInfo.outputPath('unnamed-secret-required.png') })
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'caption')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector<HTMLElement>('[data-testid=graph-canvas]')!
    return viewport.x === canvas.clientWidth / 2 - (node.x + node.layout.width / 2) * viewport.scale &&
      viewport.y === canvas.clientHeight / 2 - (node.y + node.layout.height / 2) * viewport.scale
  })).toBe(true)
  const unnamedPoint = await nodeRowPoint(page, 'caption', 'credential')
  await page.mouse.click(unnamedPoint.x, unnamedPoint.y)
  dialog = page.getByRole('dialog', { name: 'Set secret', exact: true })
  const name = dialog.getByRole('combobox', { name: 'Name', exact: true })
  await expect(name).toHaveValue('')
  await expect(name).toBeFocused()
  await expect(name).toHaveAttribute('placeholder', 'Choose or type a name')
  await expect(dialog.getByRole('button', { name: 'Save secret', exact: true })).toBeDisabled()
  await name.fill('not a name')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(dialog.getByRole('button', { name: 'Save secret', exact: true })).toBeDisabled()
  await name.fill('caption-service-new')
  await name.press('Escape')
  await dialog.getByLabel('Secret value', { exact: true }).fill('synthetic-editor-credential')
  await dialog.getByRole('button', { name: 'Save secret', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['save', 'remove', 'save'])
  expect((await activeDoc(page)).graphs.g0!.nodes.caption!.values.credential).toBe('caption-service-new')
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect((await activeDoc(page)).graphs).toEqual(unnamedGraph)
  source = 'account'
  principal = 'account-a'
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.backends.get()[0]!.connection.api.identity.account()
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'caption', inputId: 'credential', value: 'caption-service',
    } })
  })
  for (const action of ['box', 'panel']) {
    await rejectSecret()
    await expect(rejected).toBeVisible()
    await rejected.locator('.problem-box-text').click()
    await expect(box).toContainText('The service refused the secret "caption-service".')
    await page.screenshot({ path: testInfo.outputPath(`secret-named-refusal-${action}.png`) })
    const replace = action === 'box' ? box : rejected
    await replace.getByRole('button', { name: 'Replace secret', exact: true }).click()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(rejected).toBeVisible()
    await rejected.locator('.problem-box-text').click()
    await expect(box).toContainText('The service refused the secret "caption-service".')
    await replace.getByRole('button', { name: 'Replace secret', exact: true }).click()
    await dialog.getByLabel('Secret value', { exact: true }).fill('synthetic-editor-credential')
    await dialog.getByRole('button', { name: 'Save secret', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(rejected).toHaveCount(0)
    await expect(box).toHaveCount(0)
    expect(await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      const live = app.executionForTab(app.activeTab()!)!
      const original = [...app.store.executions.get().values()].find((execution) =>
        execution.ref.connection === live.ref.connection && execution.ref.prompt === live.ref.prompt)!
      return { liveErrors: live.errors.length, liveNode: live.nodes.caption?.state,
        originalErrors: original.errors.length, status: original.status }
    })).toEqual({ liveErrors: 0, liveNode: undefined, originalErrors: 1, status: 'error' })
    await page.screenshot({ path: testInfo.outputPath(`secret-replaced-${action}.png`) })
  }
  expect(writes).toEqual(['save', 'remove', 'save', 'save', 'save'])
})

async function openUntrustedSecretRun(page: Page, offersTrust: boolean) {
  const machines = [
    { name: 'local', status: 'connected', machineId: 'local', trusted: true, canChangeTrust: false },
    { name: 'Studio', status: 'connected', machineId: null, trusted: false, canChangeTrust: false },
    { name: 'RipperPC', status: 'connected', machineId: 'machine-ripper-7f3a', trusted: false, canChangeTrust: offersTrust },
  ]
  const trustWrites: unknown[] = []
  const jobs: unknown[] = []
  await page.addInitScript(() => localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } })))
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'machine-trust-fixture', schemaWire: 2 }, nodes: {
      PublishImage: { schemaVersion: 2, nodeType: 'PublishImage', displayName: 'Publish image', category: 'test', outputNode: true,
        body: [{ kind: 'input', id: 'credential', label: 'Image host', type: { kind: 'concrete', types: ['STRING'] },
          pin: false, secret: true, default: 'image-host' }] },
    },
  } }))
  await page.route('/api/projects/default', (route) => route.fulfill({ json: { project: {
    id: 'default', name: 'Default', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    environment: null, accountProject: null,
  } } }))
  await page.route('/api/projects/default/needs', (route) => route.fulfill({ json: { packs: [], installed: [], extra: [], unknown: [] } }))
  await page.route('/api/account', (route) => route.fulfill({ json: {
    available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: true,
    profile: null, signIn: { state: 'idle' }, principalRevision: 'account-a',
  } }))
  await page.route('/api/secrets', (route) => route.fulfill({ json: { names: ['image-host'], canManageDeployment: false } }))
  await page.route('/api/secrets/image-host', (route) => route.fulfill({ json: {
    name: 'image-host', set: true, source: 'account', fallback: false, canManageDeployment: false,
  } }))
  await page.route('/api/jobs', (route) => {
    jobs.push(route.request().postDataJSON())
    const ripper = machines.find((machine) => machine.name === 'RipperPC')!
    return ripper.trusted ? route.fulfill({ status: 202, json: { jobRef: 'job-trusted' } }) : route.fulfill({ status: 409, json: {
      error: 'secrets-not-ready', problems: [{
        code: 'machine-not-trusted', message: 'RipperPC is not trusted to use the secret "image-host".',
        machine: 'RipperPC', ...(offersTrust ? { action: 'Trust this machine' } : {}), nodeId: 'upload', inputId: 'credential',
      }],
    } })
  })
  await page.route('/api/machines', (route) => route.fulfill({ json: { machines } }))
  await page.route('/api/machines/*/trust', (route) => {
    const body = route.request().postDataJSON() as { machineId: string; trusted: boolean }
    expect(new URL(route.request().url()).pathname).toBe('/api/machines/RipperPC/trust')
    trustWrites.push(body)
    const machine = machines.find((entry) => entry.machineId === body.machineId)
    if (machine === undefined || trustWrites.length === 1) {
      // The machine under this name was replaced after the list was read.
      machines.find((entry) => entry.name === 'RipperPC')!.machineId = 'machine-ripper-8b21'
      return route.fulfill({ status: 409, json: { error: 'The machine changed. Refresh before changing trust' } })
    }
    machine.trusted = body.trusted
    return route.fulfill({ json: machine })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.backends.get()[0]!.connection.api.identity.account()
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'untrusted-machine', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Publish', nextOrdinal: 2,
        nodes: { upload: { id: 'upload', type: 'PublishImage', values: { credential: 'image-host' } } },
        links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { upload: { position: { x: 120, y: 120 }, size: { width: 420, height: 0 } } } } } },
    }, 'Publish image')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'upload'))
  await page.getByRole('tab', { name: /^Problems/ }).click()
  const panel = page.getByTestId('problems-panel')
  await expect(panel.getByTestId('problem-box-line')).toHaveCount(0)
  await page.getByTestId('queue-button').click()
  await expect(page.getByRole('alert').and(page.locator('.dinkster-toast-message[data-kind="error"]'))).toContainText('Run refused')
  const refusal = panel.getByTestId('problem-box-line').filter({ hasText: 'RipperPC is not trusted to use the secret "image-host".' })
  await expect(refusal).toContainText('Image host')
  await refusal.locator('.problem-box-text').click()
  const box = page.getByTestId('problem-box')
  await expect(box.getByTestId('problem-box-line').locator('.problem-box-row')).toHaveText('Image host')
  await expect(box.getByTestId('problem-box-line').locator('.problem-box-message')).toHaveText('RipperPC is not trusted to use the secret "image-host".')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getRowMarks()['upload'] ?? {})).toEqual({ credential: 'error' })
  return { panel, box, refusal, trustWrites, jobs }
}

catalogTest('a secret refused on an untrusted machine offers Trust this machine until the person trusts it', async ({ page }, testInfo) => {
  const { panel, box, refusal, trustWrites, jobs } = await openUntrustedSecretRun(page, true)
  await expect(box.getByRole('button', { name: 'Trust this machine', exact: true })).toBeVisible()
  await expect(refusal.getByRole('button', { name: 'Trust this machine', exact: true })).toBeVisible()
  // Two whole message lines fit beside the action; the quoted name stays whole.
  await expect(box.getByTestId('problem-box-line').locator('.problem-box-quoted')).toHaveText('"image-host".')
  await expect.poll(() => box.evaluate((element) => {
    const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect()
    const message = element.querySelector('.problem-box-message')!
    const text = rect('.problem-box-text')
    const action = rect('.problem-box-actions')
    const line = rect('[data-testid="problem-box-line"]')
    return {
      messageWraps: message.getClientRects().length > 1,
      quotedOnOneLine: rect('.problem-box-quoted').height <= parseFloat(getComputedStyle(message).lineHeight) + 0.5,
      actionBelow: action.y >= text.y + text.height - 1,
      actionAtRight: line.right - action.right < 12,
    }
  })).toEqual({ messageWraps: true, quotedOnOneLine: true, actionBelow: false, actionAtRight: true })
  await page.screenshot({ path: testInfo.outputPath('untrusted-machine-node.png'), animations: 'disabled' })
  await box.screenshot({ path: testInfo.outputPath('untrusted-machine-node-box.png'), animations: 'disabled' })
  await panel.screenshot({ path: testInfo.outputPath('untrusted-machine-problems.png'), animations: 'disabled' })
  const settings = page.getByTestId('machine-trust-settings')
  const control = settings.getByRole('switch', { name: 'Trust RipperPC', exact: true })
  await refusal.getByRole('button', { name: 'Trust this machine', exact: true }).click()
  await expect(control).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await refusal.locator('.problem-box-text').click()
  await box.getByRole('button', { name: 'Trust this machine', exact: true }).click()
  await expect(control).toBeFocused()
  await expect(control).toHaveAttribute('aria-checked', 'false')
  await expect(settings.locator('[data-machine="local"]')).toContainText('This machine')
  await expect(settings.locator('[data-machine="local"]')).toContainText('Trusted')
  await expect(settings.locator('[data-machine="Studio"]')).toContainText('Cannot be trusted')
  await expect(settings.getByRole('switch')).toHaveCount(1)
  expect(trustWrites).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('untrusted-machine-settings.png'), animations: 'disabled' })
  await page.keyboard.press('Space')
  const changedLine = settings.locator('[data-machine="RipperPC"] .dinkster-field-error')
  await expect(changedLine).toHaveText('RipperPC changed while this page was open. Trust was not changed.')
  await expect(changedLine.locator('svg')).toHaveCount(1)
  await expect(control).toHaveAttribute('aria-checked', 'false')
  await expect(refusal).toHaveCount(1)
  await expect(control).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('untrusted-machine-changed.png'), animations: 'disabled' })
  await page.keyboard.press('Space')
  await expect(control).toHaveAttribute('aria-checked', 'true')
  expect(trustWrites).toEqual([{ machineId: 'machine-ripper-7f3a', trusted: true }, { machineId: 'machine-ripper-8b21', trusted: true }])
  await expect(changedLine).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect(refusal).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getRowMarks()['upload'] ?? {})).toEqual({})
  await page.getByTestId('queue-button').click()
  await expect.poll(() => jobs.length).toBe(2)
  await expect.poll(() => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return app.executionsForTab(app.activeTab()!).length
  })).toBe(1)
  await expect(refusal).toHaveCount(0)
})

catalogTest('a secret refused on a machine the person may not trust shows the refusal without an action', async ({ page }, testInfo) => {
  const { box, refusal } = await openUntrustedSecretRun(page, false)
  await expect(box.getByRole('button')).toHaveCount(0)
  await expect(refusal.getByRole('button', { name: 'Trust this machine', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('untrusted-machine-no-action.png'), animations: 'disabled' })
})

catalogTest('a machine signed in to the person\'s account stops being trusted only after a confirmed press', async ({ page }, testInfo) => {
  let signedIn = true
  const machines = [
    { name: 'local', status: 'connected', machineId: 'local', trusted: true, trustSource: 'local', canChangeTrust: false, canStopTrust: false },
    { name: 'RipperPC', status: 'connected', machineId: 'machine-ripper-7f3a', trusted: true, trustSource: 'marked', canChangeTrust: true, canStopTrust: false },
    { name: 'TravelLaptop', status: 'connected', machineId: 'machine-laptop-41c9', trusted: true, trustSource: 'account', canChangeTrust: false, canStopTrust: true },
    { name: 'OfficePC', status: 'disconnected', machineId: 'machine-office-93d0', trusted: true, trustSource: 'marked', canChangeTrust: true, canStopTrust: false },
    { name: 'OldLaptop', status: 'disconnected', machineId: null, trusted: false, trustSource: null, canChangeTrust: false, canStopTrust: false },
    { name: 'dinkster-cloud', status: 'connected', machineId: 'service-cloud-02', trusted: true, trustSource: 'service', canChangeTrust: false, canStopTrust: false },
    { name: 'Studio', status: 'connected', machineId: null, trusted: false, trustSource: null, canChangeTrust: false, canStopTrust: false },
  ]
  const stopWrites: unknown[] = []
  const trustWrites: unknown[] = []
  await page.addInitScript(() => localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } })))
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'machine-stop-trust-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/account', (route) => route.fulfill({ json: {
    available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn,
    profile: null, signIn: { state: 'idle' },
    machinesUrl: 'https://account.example.test/account/security#signed-in-computers',
  } }))
  let answerMachines!: (fail: boolean) => void
  let machineReads = 0
  await page.route('/api/machines', async (route) => {
    const fail = ++machineReads <= 2 && await new Promise<boolean>((resolve) => { answerMachines = resolve })
    await route.fulfill(fail ? { status: 500, json: { error: 'unavailable' } } : { json: { machines } })
  })
  await page.route('/api/machines/*/trust', (route) => {
    expect(route.request().method()).toBe('PUT')
    expect(new URL(route.request().url()).pathname).toBe('/api/machines/OfficePC/trust')
    trustWrites.push(route.request().postDataJSON())
    // The engine answers an unmarked machine that is not connected as one without an identity.
    const office = machines.find((machine) => machine.name === 'OfficePC')!
    Object.assign(office, { machineId: null, trusted: false, trustSource: null, canChangeTrust: false })
    return route.fulfill({ json: office })
  })
  await page.route('/api/machines/*/stop-trust', (route) => {
    expect(route.request().method()).toBe('POST')
    expect(new URL(route.request().url()).pathname).toBe('/api/machines/TravelLaptop/stop-trust')
    stopWrites.push(route.request().postDataJSON())
    if (stopWrites.length === 1) return route.fulfill({ status: 503, json: { error: 'Cannot reach your account. Try again' } })
    if (stopWrites.length === 2) return route.fulfill({ status: 500, json: { error: 'revocation failed: upstream 502' } })
    // The engine answers a stopped machine as one the person may mark again.
    Object.assign(machines[2]!, { trusted: false, trustSource: null, canChangeTrust: true, canStopTrust: false })
    return route.fulfill({ json: machines[2] })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.getByTestId('settings-button').click()
  await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Machines', exact: true }).click()
  const settings = page.getByTestId('machine-trust-settings')
  const laptop = settings.locator('[data-machine="TravelLaptop"]')
  const stopButton = laptop.getByRole('button', { name: 'Stop trusting', exact: true })
  const rowStop = laptop.locator('.dinkster-setting-row').getByRole('button', { name: 'Stop trusting', exact: true })
  const confirmation = laptop.locator('.dinkster-confirmation:not([aria-hidden="true"])')
  const accountLink = settings.getByRole('link', { name: 'Computers signed in to your account', exact: true })
  const heading = settings.getByRole('heading', { name: 'Trusted to use your secrets', exact: true })
  const description = settings.getByText('A node that uses a secret runs only on a trusted machine.', { exact: true })
  const known = async () => {
    const positions = []
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await expect(heading).toBeVisible()
      await expect(description).toBeVisible()
      await expect(accountLink).toBeVisible()
      await waitForProductFonts(page)
      positions.push(await Promise.all([heading.boundingBox(), description.boundingBox(), accountLink.boundingBox()]))
    }
    return positions
  }
  await expect(settings.getByRole('status')).toHaveText('Loading machines...')
  const pendingPositions = await known()
  await expect(settings.getByRole('switch')).toHaveCount(0)
  answerMachines(true)
  await expect(settings).toContainText('Could not load machines')
  expect(await known()).toEqual(pendingPositions)
  await settings.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(settings).toContainText('Could not load machines')
  await expect(settings.getByRole('button', { name: 'Retry', exact: true })).toBeDisabled()
  expect(await known()).toEqual(pendingPositions)
  answerMachines(false)
  await expect(laptop.locator('output')).toHaveText('Trusted, signed in as you')
  expect(await known()).toEqual(pendingPositions)
  await expect(accountLink).toHaveAttribute('href', 'https://account.example.test/account/security#signed-in-computers')
  await expect(accountLink).toHaveAttribute('target', '_blank')
  await expect(accountLink).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(laptop.locator('output')).toHaveText('Trusted, signed in as you')
  for (const width of [1280, 360, 390, 430, 640, 641]) {
    await page.setViewportSize({ width, height: width > 640 ? 900 : 844 })
    await page.screenshot({ path: testInfo.outputPath(`account-computers-${width}.png`), animations: 'disabled' })
  }
  for (const width of [390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await expect.poll(() => settings.evaluate((element) => {
      const row = (name: string) => element.querySelector(`[data-machine="${name}"]`)!
      const right = row('TravelLaptop').querySelector('button')!.getBoundingClientRect().right
      const textRect = (name: string) => {
        const range = document.createRange()
        range.selectNodeContents(row(name).querySelector('output')!)
        return range.getBoundingClientRect()
      }
      const studio = row('Studio')
      const details = studio.querySelector('.dinkster-setting-copy')!.getBoundingClientRect()
      const insecure = studio.querySelector('output')!.getBoundingClientRect()
      return {
        statesAtRight: ['local', 'TravelLaptop', 'dinkster-cloud'].every((name) => Math.abs(textRect(name).right - right) < 1),
        switchesAtRight: ['RipperPC', 'OfficePC'].every((name) => Math.abs(row(name).querySelector('[role="switch"]')!.getBoundingClientRect().right - right) < 1),
        insecureBelow: insecure.top >= details.bottom,
        insecureFullWidth: Math.abs(insecure.left - details.left) < 1 && Math.abs(insecure.right - right) < 1,
        insecureLeftAligned: Math.abs(textRect('Studio').left - details.left) < 1,
      }
    })).toEqual({ statesAtRight: true, switchesAtRight: true, insecureBelow: true, insecureFullWidth: true, insecureLeftAligned: true })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(settings.getByRole('heading', { name: 'Trusted to use your secrets', exact: true })).toBeVisible()
  await expect(settings.locator('.dinkster-settings-note').first()).toHaveText('A node that uses a secret runs only on a trusted machine.')
  await expect(settings.locator('[data-machine="local"] output')).toHaveText('Trusted')
  await expect(laptop.locator('output')).toHaveText('Trusted, signed in as you')
  await expect(settings.locator('[data-machine="dinkster-cloud"] output')).toHaveText('Trusted, Dinkster service')
  const offline = settings.locator('[data-machine="OldLaptop"]')
  await expect(offline).toContainText('Not connected')
  await expect(offline.locator('.dinkster-setting-control')).toHaveText('')
  await expect(offline.locator('output, [role="switch"], button')).toHaveCount(0)
  const studio = settings.locator('[data-machine="Studio"]')
  await expect(studio.locator('output')).toHaveText('Cannot be trusted: it is not connected securely.')
  await expect(studio.getByRole('button')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: 'Stop trusting', exact: true })).toHaveCount(1)
  await expect(stopButton).toHaveAttribute('data-role', 'remove')
  const office = settings.locator('[data-machine="OfficePC"]')
  const officeSwitch = office.getByRole('switch', { name: 'Trust OfficePC', exact: true })
  await expect(office).toContainText('Not connected')
  await expect(officeSwitch).toHaveAttribute('aria-checked', 'true')
  await expect(settings.getByRole('switch')).toHaveCount(2)
  await expect(settings.getByRole('switch', { name: 'Trust RipperPC', exact: true })).toHaveAttribute('aria-checked', 'true')
  await settings.screenshot({ path: testInfo.outputPath('stop-trust-list.png'), animations: 'disabled' })
  await officeSwitch.click()
  await expect(officeSwitch).toHaveCount(0)
  await expect(office.locator('.dinkster-setting-control')).toHaveText('')
  await expect(office.locator('output, button, .dinkster-confirmation')).toHaveCount(0)
  await expect(office).toContainText('Not connected')
  expect(trustWrites).toEqual([{ machineId: 'machine-office-93d0', trusted: false }])
  await settings.screenshot({ path: testInfo.outputPath('stop-trust-office-off.png'), animations: 'disabled' })
  await laptop.screenshot({ path: testInfo.outputPath('stop-trust-signed-in-row.png'), animations: 'disabled' })
  await studio.screenshot({ path: testInfo.outputPath('stop-trust-not-secure-row.png'), animations: 'disabled' })

  await stopButton.click()
  await expect(confirmation.getByRole('heading')).toHaveCount(0)
  await expect(confirmation).toHaveText(/^TravelLaptop will be signed out of your account\./)
  await expect(confirmation.getByRole('button')).toHaveText(['Cancel', 'Stop trusting'])
  await expect(rowStop).toHaveCount(0)
  await expect(laptop.getByText('Stop trusting', { exact: true })).toHaveCount(1)
  await settings.screenshot({ path: testInfo.outputPath('stop-trust-confirmation.png'), animations: 'disabled' })
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(stopButton).toBeVisible()
  expect(stopWrites).toEqual([])

  await stopButton.click()
  await confirmation.getByRole('button', { name: 'Stop trusting', exact: true }).click()
  await expect(confirmation).toContainText('Could not reach your account. TravelLaptop is still trusted.')
  await expect(confirmation).not.toContainText('Try again')
  await expect(laptop.locator('output')).toHaveText('Trusted, signed in as you')
  await settings.screenshot({ path: testInfo.outputPath('stop-trust-unreachable.png'), animations: 'disabled' })

  await confirmation.getByRole('button', { name: 'Stop trusting', exact: true }).click()
  await expect(confirmation).toContainText('Could not stop trusting TravelLaptop.')
  await expect(confirmation).not.toContainText('upstream')
  await expect(confirmation).not.toContainText('Could not reach your account')

  await confirmation.getByRole('button', { name: 'Stop trusting', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(laptop.getByRole('switch', { name: 'Trust TravelLaptop', exact: true })).toHaveAttribute('aria-checked', 'false')
  await expect(laptop.getByRole('button', { name: 'Stop trusting', exact: true })).toHaveCount(0)
  expect(stopWrites).toEqual(Array(3).fill({ machineId: 'machine-laptop-41c9' }))
  await settings.screenshot({ path: testInfo.outputPath('stop-trust-stopped.png'), animations: 'disabled' })
  signedIn = false
  await page.reload()
  await waitForWorkspaceReady(page)
  await page.getByTestId('settings-button').click()
  await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Machines', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'Trusted to use your secrets', exact: true })).toBeVisible()
  await expect(accountLink).toHaveCount(0)
})

catalogTest('optional numeric bounds preserve zero, clear independently and show only genuine defaults', async ({ page }, testInfo) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'optional-number', schemaWire: 2 },
    nodes: { OptionalNumber: { displayName: 'Optional number', outputNode: true, body: [
      { kind: 'input', id: 'minimum', type: { kind: 'concrete', types: ['INT'] }, required: false,
        widget: { type: 'NUMBER', step: 1 } },
      { kind: 'input', id: 'maximum', type: { kind: 'concrete', types: ['INT'] }, required: false,
        widget: { type: 'NUMBER', step: 1 } },
      { kind: 'input', id: 'step', type: { kind: 'concrete', types: ['INT'] }, default: 1 },
      { kind: 'input', id: 'default', type: { kind: 'concrete', types: ['INT'] }, default: 0 },
    ] } },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ nodes: [{ id: 1, type: 'OptionalNumber', widgets_values: [] }], links: [] }, 'Optional number')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 100, scale: 1 })
  })
  const point = await nodeRowPoint(page, 'n1', 'minimum')
  await page.mouse.click(point.x, point.y)
  const field = page.locator('.widget-in-row-field input')
  await expect(field).toHaveValue('')
  const side = page.locator('.dinkster-canvas-field-side')
  await expect.soft(side).not.toContainText('Default')
  await page.screenshot({ path: testInfo.outputPath('bound-without-default.png') })
  await field.fill('0')
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  const compiledInputs = () => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const result = app.compileTab(app.activeTab()!)
    if (!result?.ok) throw new Error('optional number compile failed')
    return result.artifact.prompt?.n1?.inputs
  })
  expect(await compiledInputs()).toEqual({ minimum: 0, step: 1, default: 0 })
  await page.mouse.click(point.x, point.y)
  await expect(field).toHaveValue('0')
  await field.press('ArrowDown')
  await expect(field).toHaveValue('-1')
  await field.press('Escape')
  const open = async (key: string) => {
    const p = await nodeRowPoint(page, 'n1', key)
    await page.mouse.click(p.x, p.y)
    await expect(field).toHaveCount(1)
  }
  await open('maximum')
  await expect.soft(side).not.toContainText('Default')
  await field.fill('10')
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await open('minimum')
  await field.fill('')
  await field.press('Tab')
  await expect.poll(compiledInputs).toEqual({ maximum: 10, step: 1, default: 0 })
  await page.screenshot({ path: testInfo.outputPath('cleared-bound.png') })
  await page.keyboard.press('Escape')
  await open('maximum')
  await field.fill('')
  await page.getByTestId('graph-canvas').click({ position: { x: 800, y: 500 } })
  await expect.poll(compiledInputs).toEqual({ step: 1, default: 0 })
  await open('minimum')
  await expect.soft(field).toHaveValue('')
  await field.fill('0')
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  expect(await compiledInputs()).toEqual({ minimum: 0, step: 1, default: 0 })
  for (const [key, value] of [['step', '1'], ['default', '0']] as const) {
    await open(key)
    await expect(field).toHaveValue(value)
    await expect(side).toContainText('Default')
    await field.press('Escape')
  }
})

catalogTest('a Slider with an overflowing range explains its Number fallback', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'OverflowRange', displayName: 'Overflow range', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'FLOAT' }, optional: false, readOnly: true,
        widget: { widgetType: 'FLOAT', options: {}, default: 7, representations: {
          default: 'number', userSwitchable: true, representations: [
            { id: 'number', displayName: 'Number', widget: { widgetType: 'FLOAT', options: { display: 'number' } } },
            { id: 'slider', displayName: 'Slider', widget: { widgetType: 'FLOAT', options: { display: 'slider', min: -1e308, max: 1e308 } } },
          ],
        } },
      }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'overflow-range', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'OverflowRange', values: { amount: 7 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 }, views: { amount: 'slider' } } } } } },
    } as never, 'Overflow range')
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  })
  const point = await nodeRowPoint(page, 'n1', 'amount')
  await page.mouse.click(point.x, point.y)
  const inspection = page.locator('.dinkster-canvas-field-side')
  await expect(inspection.getByRole('button', { name: 'Display Slider', exact: true })).toBeVisible()
  await expect(inspection).toContainText('Showing Number until the range is known.')
  expect(await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    return node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'amount')?.viewId
  })).toBe('core.number')
  await page.screenshot({ path: testInfo.outputPath('overflow-slider-fallback.png') })
})

catalogTest('mixed scalar COMBO keeps typed native choices through list picks', async ({ page }, testInfo) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'scalar-combo-fixture', schemaWire: 2 },
    nodes: { ScalarCombo: { displayName: 'Mixed scalar choices', outputNode: true, body: [
      { kind: 'input', id: 'bit_depth', type: { kind: 'concrete', types: ['COMBO'] }, default: 'auto', widget: { type: 'COMBO', options: ['auto', 8, 10] } },
      { kind: 'input', id: 'identity', type: { kind: 'concrete', types: ['COMBO'] }, default: true, widget: { type: 'COMBO', options: [
        { value: 8, label: 'Integer eight' }, { value: '8', label: 'String eight' },
        { value: true, label: 'Boolean true' }, { value: 1, label: 'Integer one' },
      ] } },
    ] } },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ nodes: [{ id: 1, type: 'ScalarCombo', widgets_values: ['auto', true] }], links: [] }, 'Mixed scalar choices')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 100, scale: 1 })
  })
  const point = await nodeRowPoint(page, 'n1', 'bit_depth')
  await page.mouse.click(point.x, point.y)
  await expect(listOptions(page)).toHaveText(['auto', '8', '10'])
  await page.screenshot({ path: testInfo.outputPath('mixed-scalar-depth.png') })
  await listOptions(page).nth(1).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values.bit_depth)).toBe(8)
  await expect(listOptions(page)).toHaveCount(0)
  for (const [index, value] of [8, '8', true, 1].entries()) {
    const identity = await nodeRowPoint(page, 'n1', 'identity')
    await page.mouse.click(identity.x, identity.y)
    await expect(listOptions(page)).toHaveCount(4)
    if (index === 0) await page.screenshot({ path: testInfo.outputPath('mixed-scalar-identity.png') })
    await listOptions(page).nth(index).click()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values.identity)).toBe(value)
    await expect(listOptions(page)).toHaveCount(0)
  }
})

catalogTest('native integer RGB color edits retain numeric values without catalog warnings', async ({ page }, testInfo) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'integer-color-fixture', schemaWire: 2 },
    nodes: { IntegerColor: { displayName: 'Integer RGB color', outputNode: true, body: [
      { kind: 'input', id: 'color', type: { kind: 'concrete', types: ['INT'] }, default: 0, widget: { type: 'NUMBER', min: 0, max: 16777215, step: 1, display: 'color' } },
    ] } },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ nodes: [{ id: 1, type: 'IntegerColor', widgets_values: [66051] }], links: [] }, 'Integer RGB color')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 100, scale: 1 })
  })
  const point = await nodeRowPoint(page, 'n1', 'color')
  await page.mouse.click(point.x, point.y)
  await page.screenshot({ path: testInfo.outputPath('integer-color-open.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((problem) => problem.code === 'schema.dinkster.badNumberDisplay'))).toEqual([])
  const field = page.locator('.widget-in-row-field input')
  await expect(field).toHaveValue('#010203')
  const graphs = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
  const chooseDisplay = async (current: string, next: string): Promise<void> => {
    await page.getByRole('button', { name: `Display ${current}`, exact: true }).press('Enter')
    await page.getByRole('option', { name: next, exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.n1!.views?.color)).toBe(next.toLowerCase())
    await expect(field).toHaveCount(0)
    await page.waitForFunction((next) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')
      return node?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'color' && row.viewId === (next === 'Number' ? 'core.number' : 'core.integerColor'))
    }, next)
  }
  await expect(page.getByRole('button', { name: 'Display Color', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Display Color', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('integer-color-display-list.png') })
  await page.getByRole('option', { name: 'Number', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.n1!.views?.color)).toBe('number')
  await expect(field).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(field).toHaveValue('66051')
  await page.screenshot({ path: testInfo.outputPath('integer-color-number.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(graphs)
  await chooseDisplay('Number', 'Color')
  await page.mouse.click(point.x, point.y)
  await expect(field).toHaveValue('#010203')
  await field.fill('#ab1203')
  await page.screenshot({ path: testInfo.outputPath('integer-color-editor.png') })
  await chooseDisplay('Color', 'Number')
  await expect(field).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values.color)).toBe(11211267)
  await page.mouse.click(point.x, point.y)
  await chooseDisplay('Number', 'Color')
  await page.mouse.click(point.x, point.y)
  await expect(field).toHaveValue('#ab1203')
  await field.fill('not a color')
  await chooseDisplay('Color', 'Number')
  await expect(field).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(field).toHaveValue('11211267')
})

catalogTest('socketless native color keeps its editor and neighboring input socket', async ({ page }, testInfo) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'socketless-fixture', schemaWire: 2 },
    nodes: { SocketlessFixture: { displayName: 'Socketless color fixture', outputNode: true, body: [
      { kind: 'input', id: 'style', type: { kind: 'concrete', types: ['STRING'] }, default: 'solid' },
      { kind: 'choice', id: 'padding', shared: [], options: [{ key: 'color', rows: [
        { kind: 'input', id: 'color', type: { kind: 'concrete', types: ['STRING'] }, default: '#123456', pin: false, widget: { type: 'COLOR' } },
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7 },
      ] }] },
    ] } },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ nodes: [{ id: 1, type: 'SocketlessFixture', widgets_values: ['solid', 'color', '#abcdef', 19] }], links: [] }, 'Socketless fixture')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 100, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n1')
    return node?.layout.rows.filter((row) => row.kind === 'widget').map((row) => row.inputId)
  })).toEqual(['style', 'padding', 'padding.color', 'padding.amount'])
  const pins = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n1')!.layout.pins.map((pin) => ({ id: pin.portId, direction: pin.direction, tap: pin.widgetTap === true })))
  expect(pins).not.toContainEqual({ id: 'padding.color', direction: 'in', tap: false })
  expect(pins).toContainEqual({ id: 'padding.amount', direction: 'in', tap: false })
  expect(pins).toContainEqual({ id: 'padding.color', direction: 'out', tap: true })
  await page.screenshot({ path: testInfo.outputPath('socketless-row.png') })
  const point = await nodeRowPoint(page, 'n1', 'padding.color')
  await page.mouse.click(point.x, point.y)
  const field = page.locator('.widget-in-row-field input')
  await expect(field).toHaveValue('#abcdef')
  await field.fill('#123456')
  await field.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values['padding.color'])).toBe('#123456')
  await page.setViewportSize({ width: 600, height: 700 })
  await page.getByRole('button', { name: /^Toggle right rail/ }).click()
  const narrow = await nodeRowPoint(page, 'n1', 'padding.color')
  await page.mouse.click(narrow.x, narrow.y)
  await expect(field).toHaveValue('#123456')
  await page.screenshot({ path: testInfo.outputPath('socketless-narrow-editor.png') })
})

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

async function rowPoint(page: Page, inputId: string): Promise<{ x: number; y: number }> {
  return nodeRowPoint(page, 'widgets', inputId)
}

async function nodeRowPoint(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  const point = await page.waitForFunction(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)
    const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)
    if (node === undefined || row === undefined) return undefined
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, inputId }, { timeout: 5000 })
  return (await point.jsonValue())!
}

async function nodeHeaderPoint(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  const point = await page.waitForFunction((nodeId) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)
    if (node === undefined) return undefined
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + 12) * viewport.scale + viewport.y,
    }
  }, nodeId, { timeout: 5000 })
  return (await point.jsonValue())!
}

async function toolboxButtonPoint(page: Page, buttonId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((buttonId) => {
    const renderer = window.__dinksterTest!.renderer!
    const button = renderer.getToolboxLayout()?.buttons.find((entry) => entry.button.id === buttonId)
    if (button === undefined) throw new Error(`toolbox button ${buttonId} is not visible`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: rect.top + (button.y + button.size / 2) * viewport.scale + viewport.y,
    }
  }, buttonId)
}

const listFilter = (page: Page) => page.locator('[data-editor-surface="in-row-list"] input')
const listOptions = (page: Page) => page.locator('[data-editor-surface="in-row-list"] [role=option]')

async function openEditor(page: Page, inputId: string) {
  // Synchronize the prior expanded surface before issuing another canvas hit.
  await expect(page.getByTestId('widget-modal-surface')).toHaveCount(0)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)
  await page.getByTestId('graph-canvas').focus()
  const point = await rowPoint(page, inputId)
  await page.mouse.click(point.x, point.y)
}

async function stepperPoint(page: Page, inputId: string, side: 'left' | 'right') {
  const point = await page.waitForFunction(({ inputId, side }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'widgets')
    const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)
    if (node === undefined || row === undefined) return undefined
    const inset = row.inset!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      // Stay inside the capsule's 12px edge zone after its pin clearance.
      x: rect.left + node.x + (side === 'left' ? inset + 6 : node.layout.width - inset - 6),
      y: rect.top + node.y + row.y + row.height / 2,
    }
  }, { inputId, side }, { timeout: 5000 })
  return (await point.jsonValue())!
}

test.beforeEach(async ({ page, widgetDocument }) => {
  if (!widgetDocument) return
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'widget-editors-e2e', schemaWire: 2, graphFeatures: ['decimalInt'] },
    nodes: {},
  } }))
  await page.route('/system_stats', (route) =>
    route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
  )
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType === 'COMBO' ? 'COMBO' : widgetType }, optional: false,
      widget: { widgetType, options, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'WidgetEditorsTest', displayName: 'Widget Editors', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        widget('count', 'INT', 5, { min: 0, max: 100, step: 5 }),
        widget('amount', 'FLOAT', 1.5, { min: 0, max: 10 }),
        widget('title', 'STRING', 'old'),
        widget('notes', 'STRING', 'first', { multiline: true }),
        widget('enabled', 'BOOLEAN', false),
        widget('color', 'COLOR', '#11223380'),
        widget('choice', 'COMBO', 'dinkster.alpha', { options: [
          { value: 'dinkster.alpha', label: 'alpha', info: 'Fast baseline' },
          { value: 'dinkster.beta', label: 'beta', info: 'Detailed decoder' },
          { value: 'dinkster.gamma', label: 'gamma', info: 'Advanced solver', folder: 'Advanced/Diffusion' },
        ] }),
        widget('empty', 'COMBO', '', { options: [] }),
        widget('asset', 'ASSET', null, { accept: ['image/png'] }),
        { ...widget('strict_duration', 'BOOLEAN', false), type: { kind: 'concrete', name: 'BOOLEAN' } },
      ],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'widget-editors', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        widgets: { id: 'widgets', type: 'WidgetEditorsTest', values: {
          strict_duration: false,
        } },
        other: { id: 'other', type: 'WidgetEditorsTest', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        widgets: { position: { x: 100, y: 100 } },
        other: { position: { x: 600, y: 100 } },
      } } } },
    }, 'Widget Editors')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)
  await page.evaluate(async () => {
    await (window.__dinksterTest!.app.activeTab()!.store as unknown as { settle(): Promise<void> }).settle()
  })
})

test('Repeat menu keyboard navigation selects a role and supports cancel and undo', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FocusValues', displayName: 'Values', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'values', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } } }],
    }, {
      type: 'FocusText', displayName: 'Text list', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'texts', optional: false,
        type: { kind: 'list', element: { kind: 'concrete', name: 'STRING' } },
        widget: { widgetType: 'LIST', options: {}, element: { widgetType: 'STRING', options: {} }, default: ['red', 'blue'] } }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-focus', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Repeat choices', nextOrdinal: 3, nets: {}, reroutes: {},
          nodes: {
            values: { id: 'values', type: 'FocusValues', values: {} },
            texts: { id: 'texts', type: 'FocusText', values: {} },
            loop: { id: 'loop', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
          },
          links: { input: { id: 'input', from: { node: 'values', port: 'values' }, to: { node: 'loop', port: 'value' } } },
        },
        body: { id: 'body', name: 'Repeat values', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
          nodes: { widgets: { id: 'widgets', type: 'WidgetEditorsTest', values: {} } },
          boundary: { body: [{ kind: 'input', id: 'value', binds: { kind: 'port', node: 'widgets', port: 'count' } }] },
        },
      },
      view: { graphs: {
        g0: { nodes: { values: { position: { x: 40, y: 80 } }, texts: { position: { x: 40, y: 300 } }, loop: { position: { x: 320, y: 80 }, frame: { open: true } } } },
        body: { nodes: { widgets: { position: { x: 60, y: 80 } } } },
      } },
    }, 'Repeat choices')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) =>
    node.id === 'loop' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === '$repeat:in:value')))
  const picker = page.getByRole('menu')
  const element = picker.locator('[data-item-id="core.repeat.element"]')
  const broadcast = picker.locator('[data-item-id="core.repeat.broadcast"]')
  const elements = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.loop!.region!.elementPorts ?? [])
  const repeatRowPoint = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'loop')!
    const row = node.layout.rows.find((item) => item.inputId === '$repeat:in:value')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + (node.x + (row.inset ?? 0) + (row.width ?? node.layout.width) / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  })
  const open = async () => {
    const point = await repeatRowPoint()
    await page.mouse.click(point.x, point.y)
    await expect(picker).toBeFocused()
  }
  await open()
  await expect(broadcast).toHaveAttribute('data-checked', '')
  await page.keyboard.press('Escape')
  await expect(picker).not.toBeVisible()
  expect(await elements()).toEqual([])
  await open()
  await page.screenshot({ path: testInfo.outputPath('repeat-mouse-opened.png'), animations: 'disabled' })
  await page.keyboard.press('Home')
  await expect(picker).toHaveAttribute('aria-activedescendant', await element.getAttribute('id') as string)
  await page.keyboard.press('ArrowDown')
  await expect(picker).toHaveAttribute('aria-activedescendant', await broadcast.getAttribute('id') as string)
  await page.screenshot({ path: testInfo.outputPath('repeat-keyboard-focus.png'), animations: 'disabled' })
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(picker).not.toBeVisible()
  await expect.poll(elements).toEqual(['value'])
  const beforeUndo = await holdDisplayedScene(page)
  await page.keyboard.press('Control+z')
  await expect.poll(elements).toEqual([])
  await open()
  await expect(broadcast).toHaveAttribute('data-checked', '')
  await expect(element).not.toHaveAttribute('data-checked')
  await beforeUndo.evaluate(release => release())
  await page.screenshot({ path: testInfo.outputPath('repeat-undo.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(picker).not.toBeVisible()
  const beforeRedo = await holdDisplayedScene(page)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(elements).toEqual(['value'])
  await open()
  await expect(element).toHaveAttribute('data-checked', '')
  await expect(broadcast).not.toHaveAttribute('data-checked')
  await beforeRedo.evaluate(release => release())
  await page.screenshot({ path: testInfo.outputPath('repeat-redo.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  const textPoint = await nodeRowPoint(page, 'texts', 'texts')
  await page.mouse.click(textPoint.x, textPoint.y)
  const text = page.getByTestId('widget-editor').locator('textarea')
  await text.click()
  await expect(text).toBeFocused()
  // A clicked typing field keeps its focus frame: the shared text area draws it as its border.
  await expect(text).toHaveCSS('border-top-color', 'rgb(164, 181, 183)')
  await expect(text).toHaveValue('["red","blue"]')
  await page.screenshot({ path: testInfo.outputPath('mouse-clicked-typing-field.png'), animations: 'disabled' })
})

test('MARKDOWN previews safely and edits one undoable source string', async ({ page }, testInfo) => {
  const source = '## Workflow notes\n\n**Keep** the source and `code`.\n\n- First item\n- Second item\n\n[Safe](https://example.com) [Unsafe](javascript:alert(1))\n\n<script>alert(1)</script>\n\n![Remote](https://example.com/image.png)'
  await page.evaluate(async (source) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'MarkdownWidgetTest', displayName: 'Workflow notes', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        ...(['notes', 'readonly'] as const).map((id) => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'STRING' }, optional: false,
          widget: { widgetType: 'MARKDOWN', default: source, options: { read_only: id === 'readonly' } } })),
        { kind: 'input', id: 'title', type: { kind: 'concrete', name: 'STRING' }, optional: false,
          widget: { widgetType: 'STRING', default: 'Unchanged text', options: {} } },
      ],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'markdown-widget', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Notes', nodes: { widgets: { id: 'widgets', type: 'MarkdownWidgetTest', values: { notes: source } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Workflow notes')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, source)
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'widgets' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'notes')))
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes
  await openEditor(page, 'notes')
  const editor = page.getByTestId('markdown-editor')
  await expect(editor.getByRole('heading', { name: 'Workflow notes' })).toBeVisible()
  await expect(editor.locator('strong')).toHaveText('Keep')
  await expect(editor.locator('li')).toHaveCount(2)
  await expect(editor.getByRole('link', { name: 'Safe', exact: true })).toHaveAttribute('href', 'https://example.com')
  await expect(editor.locator('script, img, video')).toHaveCount(0)
  await expect(editor.getByRole('link', { name: 'Unsafe' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('markdown-preview-desktop.png'), animations: 'disabled' })
  await editor.getByRole('button', { name: 'Edit source' }).press('Enter')
  const input = editor.getByRole('textbox', { name: 'Markdown source' })
  await expect(input).toHaveValue(source)
  await input.fill('## Changed\n\n*draft only*')
  await page.screenshot({ path: testInfo.outputPath('markdown-source-desktop.png'), animations: 'disabled' })
  expect(await value()).toBe(source)
  await editor.getByRole('button', { name: 'Markdown preview', exact: true }).click()
  await expect(editor.getByRole('heading', { name: 'Changed' })).toBeVisible()
  await editor.getByRole('button', { name: 'Cancel' }).click()
  expect(await value()).toBe(source)
  await page.setViewportSize({ width: 900, height: 700 })
  await openEditor(page, 'notes')
  await page.screenshot({ path: testInfo.outputPath('markdown-preview-compact.png'), animations: 'disabled' })
  await editor.getByRole('button', { name: 'Edit source' }).click()
  await input.fill('## Saved\n\n**exact source**')
  await page.screenshot({ path: testInfo.outputPath('markdown-source-compact.png'), animations: 'disabled' })
  await input.press('Control+Enter')
  await expect.poll(value).toBe('## Saved\n\n**exact source**')
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(value).toBe(source)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(value).toBe('## Saved\n\n**exact source**')
  await openEditor(page, 'notes')
  await editor.getByRole('button', { name: 'Edit source' }).click()
  await input.fill('discard on Escape')
  await input.press('Escape')
  expect(await value()).toBe('## Saved\n\n**exact source**')
  await openEditor(page, 'readonly')
  await editor.getByRole('region', { name: 'Markdown preview' }).dblclick()
  await expect(editor.getByRole('textbox')).toHaveCount(0)
  await expect(editor.getByRole('button', { name: /Edit source|Commit/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('markdown-readonly-compact.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  await openEditor(page, 'readonly')
  await page.screenshot({ path: testInfo.outputPath('markdown-readonly-desktop.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await openEditor(page, 'title')
  await expect(page.getByRole('textbox', { name: 'title', exact: true })).toHaveValue('Unchanged text')
  await page.screenshot({ path: testInfo.outputPath('markdown-string-sibling.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
})

test('BUTTON actions invoke registered commands without changing widget values', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.commands.register({ id: 'fixture.capture', label: 'Capture frame', run: (payload) => {
      const calls = JSON.parse(document.body.dataset.buttonCalls ?? '[]')
      document.body.dataset.buttonCalls = JSON.stringify([...calls, payload])
    } })
    app.commands.register({ id: 'fixture.busy', label: 'Busy action', enabled: () => false, run: () => {
      throw new Error('Disabled command must not run')
    } })
    app.registerSchemas([{
      type: 'ButtonWidgetTest', displayName: 'Capture controls', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        ...([
          ['capture', { display_name: 'Capture frame', command: 'fixture.capture' }],
          ['busy', { display_name: 'Busy action', command: 'fixture.busy' }],
          ['missing', { display_name: 'Unavailable action', command: 'fixture.missing' }],
          ['disabled', { display_name: 'Disabled action', command: 'fixture.capture', disabled: true }],
        ] as const).map(([id, options]) => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'BUTTON' }, optional: false,
          widget: { widgetType: 'BUTTON', default: null, options } })),
        { kind: 'input', id: 'title', type: { kind: 'concrete', name: 'STRING' }, optional: false,
          widget: { widgetType: 'STRING', default: 'Unchanged text', options: {} } },
      ],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'button-widget', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Capture', nodes: { widgets: { id: 'widgets', type: 'ButtonWidgetTest', values: { capture: null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Capture controls')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'widgets' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'capture')))
  const graph = (await activeDoc(page)).graphs.g0
  await openEditor(page, 'capture')
  const editor = page.getByTestId('widget-editor')
  const action = editor.getByRole('button', { name: 'Capture frame', exact: true })
  await expect(action).toBeFocused()
  await expect(action).toHaveClass(/product-button/)
  await action.press('Enter')
  await action.click()
  expect(await page.evaluate(() => JSON.parse(document.body.dataset.buttonCalls ?? '[]'))).toEqual([
    { value: null, target: { kind: 'input', graphId: 'g0', nodeId: 'widgets', inputId: 'capture' } },
    { value: null, target: { kind: 'input', graphId: 'g0', nodeId: 'widgets', inputId: 'capture' } },
  ])
  await page.screenshot({ path: testInfo.outputPath('button-desktop.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(action).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('button-compact.png'), animations: 'disabled' })
  await action.press('Escape')
  for (const [input, label] of [['busy', 'Busy action'], ['missing', 'Unavailable action'], ['disabled', 'Disabled action']] as const) {
    await openEditor(page, input)
    await expect(editor.getByRole('button', { name: label, exact: true })).toBeDisabled()
    if (input === 'missing') await page.screenshot({ path: testInfo.outputPath('button-unavailable.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
  }
  expect((await activeDoc(page)).graphs.g0).toEqual(graph)
  await openEditor(page, 'title')
  await expect(editor.locator('input')).toHaveValue('Unchanged text')
  await page.screenshot({ path: testInfo.outputPath('button-text-sibling.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
})

test('FLOAT slider drafts support pointer, keyboard, Cancel and one undoable Commit', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'WidgetEditorsTest', displayName: 'Float sliders', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'FLOAT' }, optional: false, widget: { widgetType: 'FLOAT', options: { display: 'slider', min: -0.5, max: 2.5, step: 0.25, precision: 2 }, default: 0.5 } },
        { kind: 'input', id: 'ordinary', type: { kind: 'concrete', name: 'FLOAT' }, optional: false, widget: { widgetType: 'FLOAT', options: { min: -0.5, max: 2.5 }, default: 0.5 } },
      ],
    }])
  })
  for (const [width, height] of [[1440, 900], [900, 700]]) {
    await page.setViewportSize({ width: width!, height: height! })
    await openEditor(page, 'amount')
    const editor = page.getByTestId('widget-editor')
    const input = editor.locator('input')
    const fill = editor.locator('.dinkster-canvas-field-fill')
    const fillWidth = () => fill.evaluate((element) => element.getBoundingClientRect().width)
    await expect(input).toHaveValue('0.5')
    const opened = await fillWidth()
    await editor.getByRole('button', { name: 'Increase' }).click()
    await expect(input).toHaveValue('0.75')
    await expect.poll(fillWidth).toBeGreaterThan(opened)
    // Up and Down step what is typed; Shift is ten steps, held at the limit.
    await input.press('ArrowUp')
    await expect(input).toHaveValue('1')
    await input.press('Shift+ArrowDown')
    await expect(input).toHaveValue('-0.5')
    expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBeUndefined()
    const stepped = await fillWidth()
    await input.press('Control+a')
    await input.pressSequentially('2')
    await expect(input).toHaveValue('2')
    await expect.poll(fillWidth).toBeGreaterThan(stepped)
    await page.screenshot({ path: testInfo.outputPath(`float-slider-${width}.png`), animations: 'disabled' })
    await input.press('Escape')
    await expect(editor).toHaveCount(0)
    expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBeUndefined()
  }
  await openEditor(page, 'amount')
  await page.getByTestId('widget-editor').locator('input').fill('1.2346')
  await page.getByTestId('widget-editor').locator('input').press('Enter')
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBe(1.23)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBeUndefined()
  await openEditor(page, 'ordinary')
  await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
  await expect(page.getByTestId('widget-editor').locator('.dinkster-canvas-field-fill')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('float-number-sibling.png'), animations: 'disabled' })
  await page.getByTestId('widget-editor').locator('input').press('Escape')
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.redo())
  for (const representationId of ['number', 'slider']) {
    const point = await rowPoint(page, 'amount')
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.locator('[data-item-id="core.widget.representation"]').hover()
    await page.locator(`[data-item-id="core.widget.representation.${representationId}"]`).click()
    await expect.poll(async () => {
      const view = (await activeDoc(page)).view.graphs.g0!.nodes.widgets as { views?: Record<string, string> }
      return view.views?.amount
    }).toBe(representationId)
    expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBe(1.23)
    await openEditor(page, 'amount')
    await expect(page.getByTestId('widget-editor').locator('input')).toHaveValue('1.23')
    await expect(page.getByTestId('widget-editor').locator('.dinkster-canvas-field-fill')).toHaveCount(representationId === 'slider' ? 1 : 0)
    await page.getByTestId('widget-editor').locator('input').press('Escape')
  }
})

catalogTest('numeric union uses FLOAT editing in canvas and exposed AppView without changing its socket', async ({ page }, testInfo) => {
  const fixture = JSON.parse(readFileSync(new URL('../../core/fixtures/dinkster-nodes.json', import.meta.url), 'utf8'))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1,
    dinkster: { ...fixture.dinkster, version: 'numeric-union-e2e', graphFeatures: ['decimalInt'] },
    nodes: { 'test.numeric_union': fixture.nodes['test.numeric_union'] },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.settings.set('features.appView.enabled', true)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'numeric-union-editors', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Frame rate', nodes: { widgets: { id: 'widgets', type: 'test.numeric_union', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Frame rate')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'widgets' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'frame_rate')))
  await openEditor(page, 'frame_rate')
  const editor = page.getByTestId('widget-editor')
  const field = editor.locator('input')
  await expect(editor).toHaveAttribute('data-editor-mode', 'FLOAT')
  await expect(field).toHaveValue('25')
  await page.screenshot({ path: testInfo.outputPath('numeric-union-exact-open.png'), animations: 'disabled' })
  await field.fill('23.976')
  await page.screenshot({ path: testInfo.outputPath('numeric-union-canvas.png'), animations: 'disabled' })
  await field.press('Enter')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.frame_rate).toBe(23.976)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'params.expose', params: { graphId: 'g0', nodeId: 'widgets', inputId: 'frame_rate' } }))
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  const exposed = page.getByTestId('app-view-number')
  await expect(exposed).toHaveValue('23.976')
  await exposed.fill('24')
  await exposed.blur()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.frame_rate).toBe(24)
  await page.screenshot({ path: testInfo.outputPath('numeric-union-app-view.png'), animations: 'disabled' })
})

test('primitive list edits preserve arrays in canvas and exposed AppView controls', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.settings.set('features.appView.enabled', true)
    app.registerSchemas([{
      type: 'PrimitiveListEditorTest', displayName: 'Text list', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'texts', optional: false,
        type: { kind: 'list', element: { kind: 'concrete', name: 'STRING' } },
        widget: { widgetType: 'LIST', options: {}, element: { widgetType: 'STRING', options: { multiline: false } }, default: ['red', 'blue'] },
      }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'primitive-list-editors', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Text list', nodes: { widgets: { id: 'widgets', type: 'PrimitiveListEditorTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Text list')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'widgets' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'texts')))
  await openEditor(page, 'texts')
  const editor = page.getByTestId('widget-editor')
  const field = editor.locator('textarea')
  await expect(field).toHaveValue('["red","blue"]')
  const canvasPath = testInfo.outputPath('primitive-list-canvas.png')
  await page.screenshot({ path: canvasPath, animations: 'disabled' })
  await testInfo.attach('primitive-list-canvas', { path: canvasPath, contentType: 'image/png' })
  await field.fill('[["red"]]')
  await page.getByTestId('widget-editor-commit').click()
  await expect(page.getByTestId('widget-editor-error')).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.texts).toBeUndefined()
  await field.fill('["blue,green","line\\nnext",""]')
  await field.press('Control+Enter')
  await expect(editor).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.texts).toEqual(['blue,green', 'line\nnext', ''])
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'params.expose', params: { graphId: 'g0', nodeId: 'widgets', inputId: 'texts' } }))
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  const exposed = page.getByTestId('app-view-text')
  await expect(exposed).toHaveValue('blue,green\nline\nnext\n')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.texts).toEqual(['blue,green', 'line\nnext', ''])
  await exposed.fill('violet\namber')
  await exposed.blur()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.texts).toEqual(['violet', 'amber'])
  const appPath = testInfo.outputPath('primitive-list-app-view.png')
  await page.screenshot({ path: appPath, animations: 'disabled' })
  await testInfo.attach('primitive-list-app-view', { path: appPath, contentType: 'image/png' })
})

test('INT corrects typed whole numbers to their limit and step and keeps the stored value for malformed text', async ({ page }) => {
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count
  const problem = page.getByTestId('widget-editor').locator('.dinkster-canvas-side-problem')
  await openEditor(page, 'count')
  let input = page.getByTestId('widget-editor').locator('input')
  await input.fill('42')
  await expect(problem).toHaveText('Not a multiple of 5.')
  await expect(page.locator('.dinkster-canvas-side-reading')).toHaveText('= 40')
  await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(40)

  // Fractional text is not rounded silently: the side part says what Enter stores.
  await openEditor(page, 'count'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('2.7')
  await expect(problem).toHaveText('Not a multiple of 5.')
  await expect(page.locator('.dinkster-canvas-side-reading')).toHaveText('= 5')
  await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(5)

  // Non-numeric text never commits: the stored value is retained verbatim
  // and Enter closes the field without a write.
  await openEditor(page, 'count'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('not a number')
  await expect(problem).toHaveText('Not a number.')
  await expect(page.locator('.dinkster-canvas-side-reading')).toHaveText('Enter keeps 5.')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(5)

  // Escape cancels a pending edit outright.
  await openEditor(page, 'count'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('77'); await input.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(5)

  // A typed whole number past a limit is corrected to that limit.
  await openEditor(page, 'count'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('999')
  await expect(problem).toHaveText('Above 100.')
  await expect(page.locator('.dinkster-canvas-side-reading')).toHaveText('= 100')
  await input.press('Enter')
  await expect.poll(value).toBe(100)
})

test('uint64 INT values edit, step, reload, and compile without precision loss', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'ExactSeedE2E', displayName: 'Exact Seed', category: 'test', source: 'v3', isOutputNode: true,
      body: [{
        kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: {
          widgetType: 'INT',
          options: { min: 0, max: '18446744073709551615', step: 1 },
          default: 0,
          controller: 'after_generate',
        },
      }],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'exact-seed-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        widgets: { id: 'widgets', type: 'ExactSeedE2E', values: { seed: '18446744073709551614' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 180, y: 160 }, size: { width: 400, height: 70 } } } } } },
    }, 'Exact Seed')
    ;(test.app as any).shell.statusBarVisible.set(false)
    test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })

  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'widgets')?.layout.rows
    .some((row) => row.kind === 'widget' && row.inputId === 'seed'))).toBe(true)
  const increment = await stepperPoint(page, 'seed', 'right')
  await page.mouse.click(increment.x, increment.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.widgets!.values.seed))
    .toBe('18446744073709551615')

  await openEditor(page, 'seed')
  const editor = page.getByTestId('widget-editor')
  await expect(editor.locator('input')).toHaveValue('18446744073709551615')
  // The type's own maximum counts as no limit, so the range has one side.
  await expect(editor.locator('.dinkster-canvas-side-facts')).toContainText('Range0 or more')
  const screenshotPath = testInfo.outputPath('uint64-exact-integer-editor.png')
  await page.screenshot({ path: screenshotPath, animations: 'disabled' })
  await testInfo.attach('uint64-exact-integer-editor', { path: screenshotPath, contentType: 'image/png' })
  await page.keyboard.press('Escape')

  const proof = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as any
    const exported = JSON.stringify(app.activeTab()!.store.doc)
    await app.openDocument(JSON.parse(exported), 'Reloaded Exact Seed')
    const tab = app.activeTab()!
    const result = app.compileTab(tab)
    if (result === undefined || !result.ok) throw new Error(`compile failed: ${JSON.stringify(result?.diagnostics)}`)
    return {
      stored: tab.store.doc.graphs.g0.nodes.widgets.values.seed,
      submitted: result.artifact.prompt.widgets.inputs.seed,
    }
  })
  expect(proof).toEqual({
    stored: '18446744073709551615',
    submitted: { $int: '18446744073709551615' },
  })
})

test('unbounded INT stepping crosses the JavaScript safe-integer boundary exactly', async ({ page }) => {
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'UnboundedIntE2E', displayName: 'Unbounded Integer', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 0 },
      }],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'unbounded-int-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        widgets: { id: 'widgets', type: 'UnboundedIntE2E', values: { seed: Number.MAX_SAFE_INTEGER } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 180, y: 160 } } } } } },
    }, 'Unbounded Integer')
    test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })

  const increment = await stepperPoint(page, 'seed', 'right')
  await page.mouse.click(increment.x, increment.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.widgets!.values.seed))
    .toBe('9007199254740992')

  const decrement = await stepperPoint(page, 'seed', 'left')
  await page.mouse.click(decrement.x, decrement.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.widgets!.values.seed))
    .toBe(Number.MAX_SAFE_INTEGER)
})

test('FR15 an empty numeric commit never writes zero', async ({ page }) => {
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count
  await openEditor(page, 'count')
  let input = page.getByTestId('widget-editor').locator('input')
  await input.fill('42'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(40)

  // Number('') is 0 - an empty or whitespace commit keeps the stored value, not 0.
  for (const raw of ['', '   ']) {
    await openEditor(page, 'count'); input = page.getByTestId('widget-editor').locator('input')
    await input.fill(raw)
    await expect(page.getByTestId('widget-editor').locator('.dinkster-canvas-side-problem')).toHaveText('Not a number.')
    await expect(page.locator('.dinkster-canvas-side-reading')).toHaveText('Enter keeps 40.')
    await input.press('Enter')
    await expect(page.getByTestId('widget-editor')).toHaveCount(0)
    expect(await value()).toBe(40)
  }
})

test('FR15 Enter during an IME composition never commits an editor', async ({ page }) => {
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count
  await openEditor(page, 'count')
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill('55')
  // A composing Enter (isComposing: true) selects the IME candidate; it must
  // not commit or close the editor.
  await input.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(input).toBeVisible()
  expect(await value()).toBeUndefined()
  // A real Enter after composition commits normally.
  await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(55)
})

test('FR15 a composing Enter never commits the COMBO, multiline, or COLOR editors', async ({ page }) => {
  // Each surface wires its own Enter handler, so each guard is pinned
  // through its own rendered editor.
  const values = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values

  // COMBO: a composing Enter selects the IME candidate, not the highlighted option.
  await openEditor(page, 'choice')
  const search = listFilter(page)
  await search.fill('be'); await search.press('ArrowDown')
  await search.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(search).toBeVisible()
  expect((await values()).choice).toBeUndefined()
  await search.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await values()).choice).toBe('dinkster.beta')

  // Multiline: the modifier commit (Ctrl+Enter) is composition-guarded too.
  await openEditor(page, 'notes')
  const textarea = page.getByTestId('widget-editor').locator('textarea')
  await textarea.fill('composed text')
  await textarea.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(page.getByTestId('widget-editor')).toBeVisible()
  expect((await values()).notes).toBeUndefined()
  await textarea.press('Control+Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await values()).notes).toBe('composed text')

  // COLOR: the color field's Enter carries the same guard. The field has no
  // opacity, so the stored code drops it.
  await openEditor(page, 'color')
  const colorText = page.locator('.widget-in-row-field input')
  await colorText.fill('#00ff3380')
  await colorText.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(colorText).toBeVisible()
  expect((await values()).color).toBeUndefined()
  await colorText.press('Enter')
  await expect(colorText).toHaveCount(0)
  expect((await values()).color).toBe('#00ff33')
})

test('numeric compact stepping stays primary while the in-row field supports exact commit/cancel', async ({ page }) => {
  await openEditor(page, 'count')
  const editor = page.getByTestId('widget-editor')
  const field = page.getByRole('textbox', { name: 'count', exact: true })
  await expect(field).toBeVisible()
  await expect(field).toHaveAttribute('aria-description', 'INT')
  await expect(editor).toHaveAttribute('data-editor-surface', 'in-row')
  await expect(page.getByTestId('widget-modal-surface')).toHaveCount(0)
  await expect(editor.getByRole('button', { name: 'Decrease' })).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Increase' })).toBeVisible()
  const facts = editor.locator('.dinkster-canvas-side-facts')
  await expect(facts).toContainText('Range0 to 100')
  await expect(facts).toContainText('Step5')
  await expect(facts).toContainText('Default5')

  await editor.locator('input').fill('44')
  await editor.locator('input').press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()

  await openEditor(page, 'count')
  await editor.locator('input').fill('45')
  await editor.locator('input').press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(45)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()

  await openEditor(page, 'count')
  const railToggle = page.getByRole('button', { name: /^Toggle right rail/ })
  await railToggle.focus()
  const outcome = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'widgets', inputId: 'count', value: 70,
    } })
  })
  expect(outcome.ok).toBe(true)
  await expect(editor).toHaveCount(0)
  await expect(railToggle).toBeFocused()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(70)
})

test('numeric editors select all while native arrows collapse the selection', async ({ page }) => {
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openEditor(page, 'count')
  const numeric = page.getByRole('textbox', { name: 'count', exact: true })
  await expect(numeric).toHaveAttribute('aria-description', 'INT')
  await expect(numeric).toBeFocused()
  expect(await numeric.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length])).toEqual([0, 1, 1])
  await numeric.pressSequentially('42')
  await expect(numeric).toHaveValue('42')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await numeric.press('Escape')
  await expect(numeric).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).toBeFocused()

  await openEditor(page, 'count')
  const left = page.getByRole('textbox', { name: 'count', exact: true })
  await left.press('ArrowLeft')
  expect(await left.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 0])
  await left.press('Escape')

  await openEditor(page, 'count')
  const right = page.getByRole('textbox', { name: 'count', exact: true })
  const length = await right.evaluate((el: HTMLInputElement) => el.value.length)
  await right.press('ArrowRight')
  expect(await right.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([length, length])
  await right.press('Escape')

  await openEditor(page, 'title')
  const text = page.getByRole('textbox', { name: 'title', exact: true })
  await expect(text).toBeFocused()
  const textSelection = await text.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length])
  expect(textSelection[0]).toBe(textSelection[1])
  expect(textSelection.slice(0, 2)).not.toEqual([0, textSelection[2]])
  await text.press('Escape')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)

  await openEditor(page, 'count')
  const committed = page.getByRole('textbox', { name: 'count', exact: true })
  await committed.pressSequentially('77')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await committed.press('Enter')
  await expect(committed).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision + 1)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(75)
})

test('widget popover keeps interior chrome open, Cancel and Escape discard, and canvas click-away commits', async ({ page }) => {
  await openEditor(page, 'count')
  const editor = page.getByTestId('widget-editor')
  await editor.locator('input').fill('73')
  await editor.locator('.dinkster-canvas-side-facts dt').first().click()
  await expect(editor.locator('input')).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()

  await editor.locator('input').press('Escape')
  await expect(editor).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()

  await openEditor(page, 'count')
  await page.getByTestId('widget-editor').locator('input').fill('74')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()

  await openEditor(page, 'count')
  await page.getByTestId('widget-editor').locator('input').fill('75')
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  const before = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  const start = { x: canvas.x + canvas.width - 140, y: canvas.y + canvas.height / 2 }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await page.mouse.move(start.x + 70, start.y + 35, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())).toEqual({
    x: before.x + 70,
    y: before.y + 35,
    scale: before.scale,
  })
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(75)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision + 1)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()
})

test('one outside click commits the first editor and opens a second widget on the same or another node', async ({ page }) => {
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openEditor(page, 'title')
  await page.getByTestId('widget-editor').locator('input').fill('first title')
  const sameNode = await rowPoint(page, 'count')
  await page.mouse.click(sameNode.x, sameNode.y)
  await expect(page.getByRole('textbox', { name: 'count', exact: true })).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBe('first title')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision + 1)

  await page.getByTestId('widget-editor').locator('input').fill('61')
  const otherNode = await nodeRowPoint(page, 'other', 'amount')
  await page.mouse.click(otherNode.x, otherNode.y)
  await expect(page.getByRole('textbox', { name: 'amount', exact: true })).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(60)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision + 2)
  await page.keyboard.press('Escape')
})

test('invalid popover text is dropped on click-away without a document write', async ({ page }) => {
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openEditor(page, 'count')
  await page.getByTestId('widget-editor').locator('input').fill('invalid')
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  await page.mouse.click(canvas.x + canvas.width - 40, canvas.y + canvas.height - 40)
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
})

test('the initiating click-away press still selects a node or activates its toolbar', async ({ page }) => {
  const canvas = page.getByTestId('graph-canvas')
  await page.mouse.click(...Object.values(await nodeHeaderPoint(page, 'widgets')) as [number, number])
  await expect(canvas).toHaveAttribute('data-selection', '1')

  await openEditor(page, 'count')
  await page.getByTestId('widget-editor').locator('input').fill('62')
  const more = await toolboxButtonPoint(page, 'core.more')
  await page.mouse.click(more.x, more.y)
  await expect(page.getByTestId('context-menu')).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBe(60)
  await page.keyboard.press('Escape')

  await openEditor(page, 'title')
  await page.getByTestId('widget-editor').locator('input').fill('selected another node')
  const other = await nodeHeaderPoint(page, 'other')
  await page.mouse.click(other.x, other.y)
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBe('selected another node')
  await expect(canvas).toHaveAttribute('data-selection', '1')
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()?.x ?? 0)).toBeGreaterThan(500)
})

test('a composing Escape does not close the STRING popover or write its draft', async ({ page }) => {
  await openEditor(page, 'title')
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill('composing draft')
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
  await expect(input).toBeVisible()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBeUndefined()
  await input.press('Escape')
})

test('Escape discards a STRING draft and a COLOR draft', async ({ page }) => {
  await openEditor(page, 'title')
  await page.getByTestId('widget-editor').locator('input').fill('discarded text')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBeUndefined()

  await openEditor(page, 'color')
  await page.locator('.widget-in-row-field input').fill('#abcdef')
  await page.keyboard.press('Escape')
  await expect(page.locator('.widget-in-row-field')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.color).toBeUndefined()
})

test('widget popover is anchored, non-draggable, Escape-restoring, and fits a sub-320px viewport', async ({ page }) => {
  // Number and color rows edit in their row; MARKDOWN keeps the shared popover frame.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'MarkdownPopoverTest', displayName: 'Notes', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'notes', type: { kind: 'concrete', name: 'STRING' }, optional: false,
        widget: { widgetType: 'MARKDOWN', default: '## Notes', options: {} } }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'markdown-popover', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Notes', nodes: { widgets: { id: 'widgets', type: 'MarkdownPopoverTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Notes')
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'widgets' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'notes')))
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 650, y: 0, scale: 1 }))
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('rail-toggle')).toHaveAttribute('aria-pressed', 'false')
  await openEditor(page, 'notes')
  const dialog = page.getByRole('dialog', { name: 'Edit notes MARKDOWN' })
  const editor = page.getByTestId('markdown-editor')
  await page.setViewportSize({ width: 1200, height: 900 })
  // Viewport emulation can return before the window resize clamp runs.
  await expect.poll(async () => {
    const bounds = await dialog.boundingBox()
    const canvas = await page.getByTestId('graph-canvas').boundingBox()
    return bounds && canvas
      ? bounds.x + bounds.width - canvas.x - canvas.width
      : Number.POSITIVE_INFINITY
  }).toBeLessThanOrEqual(0)
  const moderate = await dialog.boundingBox()
  const canvas = await page.getByTestId('graph-canvas').boundingBox()
  expect(moderate!.x + moderate!.width).toBeLessThanOrEqual(canvas!.x + canvas!.width)
  const header = editor.getByTestId('widget-editor-header')
  await header.hover({ position: { x: 20, y: 10 } })
  const headerBox = await header.boundingBox()
  await page.mouse.down()
  await expect(editor).toBeVisible()
  await page.mouse.move(headerBox!.x + 90, headerBox!.y + 40)
  await expect(editor).toBeVisible()
  await page.mouse.up()
  expect(await dialog.boundingBox()).toEqual(moderate)
  await expect(editor.getByTestId('widget-editor-resize-handle')).toHaveCount(0)

  await page.setViewportSize({ width: 280, height: 240 })
  // Let responsive metadata reflow and ResizeObserver clamping settle.
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ))
  await expect.poll(async () => {
    const bounds = await dialog.boundingBox()
    return bounds === null ? Number.POSITIVE_INFINITY : bounds.x + bounds.width
  }).toBeLessThanOrEqual(280)
  const before = await dialog.boundingBox()
  expect(before!.x).toBeGreaterThanOrEqual(0)
  expect(before!.y).toBeGreaterThanOrEqual(0)
  expect(before!.x + before!.width).toBeLessThanOrEqual(280)
  expect(before!.y + before!.height).toBeLessThanOrEqual(240)
  expect(await editor.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto')

  await page.setViewportSize({ width: 1200, height: 900 })
  await expect.poll(async () => (await dialog.boundingBox())?.width ?? 0).toBeGreaterThan(before!.width)
  const expanded = await dialog.boundingBox()
  const expandedCanvas = await page.getByTestId('graph-canvas').boundingBox()
  expect(expanded!.x + expanded!.width).toBeLessThanOrEqual(expandedCanvas!.x + expandedCanvas!.width)
  expect(expanded!.y + expanded!.height).toBeLessThanOrEqual(900)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
})

test('INT and single-line STRING popover blur does not commit while in-node multiline blur does', async ({ page }) => {
  await openEditor(page, 'count')
  const int = page.getByTestId('widget-editor').locator('input')
  await int.fill('12'); await int.blur()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count).toBeUndefined()
  // The field stays open with what was typed; Escape discards it.
  await expect(int).toHaveValue('12')
  await int.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)

  await openEditor(page, 'title')
  const str = page.getByTestId('widget-editor').locator('input')
  await str.fill('not committed by blur'); await str.blur()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBeUndefined()
  await expect(str).toHaveValue('not committed by blur')
  await str.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)

  // The in-node multiline textarea keeps its established blur-commit path.
  await openEditor(page, 'notes')
  const textarea = page.getByTestId('widget-editor').locator('textarea')
  await textarea.fill('multi\nblur'); await textarea.blur()
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toBe('multi\nblur')
})

test('FLOAT rejects non-finite input and applies commit precision including scientific notation', async ({ page }) => {
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount
  // Non-finite parses (Number('Infinity') is Infinity) but never commits:
  // JSON has no representation for it and the stored value must survive.
  for (const bad of ['Infinity', '-Infinity', 'NaN']) {
    await openEditor(page, 'amount')
    const input = page.getByTestId('widget-editor').locator('input')
    await input.fill(bad); await input.press('Enter')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('widget-editor')).toHaveCount(0)
    expect(await value(), bad).toBeUndefined()
  }
  await openEditor(page, 'amount')
  let input = page.getByTestId('widget-editor').locator('input')
  await input.fill('0.1234567890123456'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(0.123457)
  // Scientific notation is ordinary Number syntax.
  await openEditor(page, 'amount'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('1e-3'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect(await value()).toBe(0.001)
})

test('a very long STRING commits intact and its compact row truncates rather than growing', async ({ page }) => {
  const long = 'x'.repeat(5000)
  await openEditor(page, 'title')
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill(long); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBe(long)
  // The node body must not balloon: the widget row keeps its one-row height.
  const row = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'widgets')!
    const r = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'title')!
    return { height: r.height, width: node.layout.width }
  })
  expect(row.height).toBeLessThan(60)
  expect(row.width).toBeLessThan(1000)
})

test('FLOAT commits fractions, Enter commits, Escape cancels, and typed commits clamp to bounds', async ({ page }) => {
  await openEditor(page, 'amount')
  let input = page.getByTestId('widget-editor').locator('input')
  await input.fill('2.75'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBe(2.75)
  await openEditor(page, 'amount'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('8.25'); await input.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBe(2.75)
  await openEditor(page, 'amount'); input = page.getByTestId('widget-editor').locator('input')
  // Typed commits clamp to schema bounds without applying step quantization.
  await input.fill('12.5'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount).toBe(10)
})

test('numeric row edge steppers use schema defaults and bounds; each click is one undo step', async ({ page }) => {
  const count = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.count
  const amount = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.amount

  await page.mouse.click(...Object.values(await stepperPoint(page, 'count', 'right')) as [number, number])
  await expect.poll(count).toBe(10)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect.poll(count).toBeUndefined()

  await page.mouse.click(...Object.values(await stepperPoint(page, 'amount', 'right')) as [number, number])
  await expect.poll(amount).toBeCloseTo(1.6)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)
  await page.mouse.click(...Object.values(await stepperPoint(page, 'amount', 'left')) as [number, number])
  await expect.poll(amount).toBeCloseTo(1.5)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)

  // A center click retains the text editor behavior.
  await openEditor(page, 'count')
  await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
  await page.getByTestId('widget-editor').locator('input').fill('100')
  await page.getByTestId('widget-editor').locator('input').press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await page.mouse.click(...Object.values(await stepperPoint(page, 'count', 'right')) as [number, number])
  expect(await count()).toBe(100)
})

test('numeric edge controls step an intrinsic default while body activation remains deliberate', async ({ page }) => {
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'IntrinsicNumericTest', displayName: 'Intrinsic Numeric', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: { min: 2, max: 4, step: 0.5 } },
      }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'intrinsic-numeric', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { widgets: { id: 'widgets', type: 'IntrinsicNumericTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
    }, 'Intrinsic Numeric')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.mouse.click(...Object.values(await stepperPoint(page, 'value', 'right')) as [number, number])
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.value).toBe(2.5)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)
  await page.mouse.click(...Object.values(await stepperPoint(page, 'value', 'left')) as [number, number])
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.value).toBe(2)
  await expect(page.getByTestId('widget-popover-layer')).toHaveCount(0)
  await openEditor(page, 'value')
  await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
  await expect(page.getByTestId('widget-editor').locator('.dinkster-canvas-side-facts')).toContainText('Range2.0 to 4.0')
  await expect(page.getByTestId('widget-editor').locator('.dinkster-canvas-side-facts')).toContainText('Step0.5')
})

test('tap companions keep INT and STRING defaults, edits, and dormant sink values in the same neutral presentation', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.evaluate(async () => {
    const widget = (id: string, widgetType: string, defaultValue: unknown) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options: {}, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'PassThroughTest', displayName: 'Pass Through', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        widget('number', 'INT', 0),
        widget('text', 'STRING', ''),
        {
          ...widget('configuration_strength_after_generation', 'FLOAT', 1.3),
          widget: { widgetType: 'FLOAT', options: { step: 0.01 }, default: 1.3 },
        },
      ],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'pass-through', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          source: { id: 'source', type: 'PassThroughTest', values: {} },
          sink: { id: 'sink', type: 'PassThroughTest', values: {} },
        },
        links: {
          number: { id: 'number', from: { node: 'source', tap: 'number' }, to: { node: 'sink', port: 'number' } },
          text: { id: 'text', from: { node: 'source', tap: 'text' }, to: { node: 'sink', port: 'text' } },
          cfg: {
            id: 'cfg',
            from: { node: 'source', tap: 'configuration_strength_after_generation' },
            to: { node: 'sink', port: 'configuration_strength_after_generation' },
          },
        },
        nets: {}, reroutes: {}, nextOrdinal: 10,
      } },
      view: { graphs: { g0: { nodes: { source: { position: { x: 100, y: 100 } }, sink: { position: { x: 620, y: 100 } } } } } },
    }, 'Pass Through')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const companions = () => page.evaluate(() => structuredClone((window.__dinksterTest!.renderer as any).companions))
  await expect.poll(companions).toEqual({ sink: {
    number: { value: 0 }, text: { value: '' }, configuration_strength_after_generation: { value: 1.3 },
  } })
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  const proxy = page.getByTestId('canvas-widget-a11y')
    .filter({ has: page.getByText('Pass Through, configuration strength after generation', { exact: true }) })
    .last()
  await proxy.focus()
  await expect(page.getByTestId('app-tooltip').getByText('From wire: 1.3', { exact: true })).toBeVisible()
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 1.3')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.mirrorPreviews', false))
  await expect(proxy).toBeFocused()
  await expect(page.getByTestId('app-tooltip').getByText('From wire: 1.3', { exact: true })).toBeVisible()
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 1.3')
  await page.screenshot({ path: test.info().outputPath('focused-after-overlay-refresh.png') })
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.mirrorPreviews', true))
  await expect(proxy).toBeFocused()
  expect(await proxy.evaluate((element) => getComputedStyle(element.parentElement!).pointerEvents)).toBe('none')
  const sourcePoint = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'source')!
    const row = node.layout.rows.find((candidate) =>
      candidate.kind === 'widget' && candidate.inputId === 'configuration_strength_after_generation')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
  })
  await page.mouse.click(sourcePoint.x, sourcePoint.y)
  await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
  // The keyboard list stays available while a row is edited in place.
  await expect(proxy).toHaveCount(1)
  await page.getByTestId('widget-editor').locator('input').press('Escape')
  await page.keyboard.press('Control+,')
  await expect(page.getByRole('region', { name: 'Settings', exact: true })).toBeVisible()
  await expect(page.getByTestId('canvas-widget-a11y')).toHaveCount(0)
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
  await page.getByRole('tab', { name: /Pass Through/ }).click()
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'source', inputId: 'number', value: 0 } })
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'source', inputId: 'text', value: '' } })
  })
  await expect.poll(companions).toEqual({ sink: {
    number: { value: 0 }, text: { value: '' }, configuration_strength_after_generation: { value: 1.3 },
  } })
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'source', inputId: 'number', value: 7 } })
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'source', inputId: 'text', value: 'changed' } })
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'sink', inputId: 'number', value: 99 } })
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'sink', inputId: 'text', value: 'dormant' } })
    tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'sink', inputId: 'configuration_strength_after_generation', value: 8,
    } })
  })
  await expect.poll(companions).toEqual({ sink: {
    number: { value: 7 }, text: { value: 'changed' }, configuration_strength_after_generation: { value: 1.3 },
  } })
  await proxy.focus()
  await expect(page.getByTestId('app-tooltip').getByText('From wire: 1.3', { exact: true })).toBeVisible()
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 8.0')
  const clip = await page.evaluate(() => {
    const nodes = window.__dinksterTest!.renderer!.getScene().nodes.filter((node) => node.id === 'source' || node.id === 'sink')
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const left = Math.min(...nodes.map((node) => node.x)) - 12
    const top = Math.min(...nodes.map((node) => node.y)) - 12
    const right = Math.max(...nodes.map((node) => node.x + node.layout.width)) + 12
    const bottom = Math.max(...nodes.map((node) => node.y + node.layout.height)) + 12
    return { x: canvas.left + left, y: canvas.top + top, width: right - left, height: bottom - top }
  })
  const screenshotPath = test.info().outputPath('neutral-tap-companions.png')
  await page.screenshot({ path: screenshotPath, clip, animations: 'disabled' })
  await test.info().attach('neutral-tap-companions', {
    path: screenshotPath,
    contentType: 'image/png',
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    await app.openDocument({ ...doc, lineage: 'pass-through-other' }, 'Other Pass Through')
  })
  await expect(proxy).not.toBeFocused()
  await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
  await proxy.focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 8.0')
  expect(pageErrors).toEqual([])
})

test('a changed producer exposes stale/unproven companion wording while styling interactions stay mutation-free', async ({ page }, testInfo) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 2, mobile: false,
  })
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2)
  await page.evaluate(async () => {
    const concreteInt = { kind: 'concrete', name: 'INT' } as const
    window.__dinksterTest!.app.registerSchemas([{
      type: 'UnprovenSourceTest', displayName: 'Unproven Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: concreteInt, optional: false, widget: { widgetType: 'INT', options: {}, default: 512 } },
        { kind: 'output', id: 'out', type: concreteInt },
      ],
    }, {
      type: 'UnprovenSinkTest', displayName: 'Unproven Sink', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'width', type: concreteInt, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 512 },
      }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'unproven-companion', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          source: { id: 'source', type: 'UnprovenSourceTest', values: {} },
          sink: { id: 'sink', type: 'UnprovenSinkTest', values: { width: 640 } },
        },
        links: { width: { id: 'width', from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'width' } } },
        nets: {}, reroutes: {}, nextOrdinal: 5,
      } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 100, y: 100 } }, sink: { position: { x: 500, y: 100 } },
      } } } },
    }, 'Unproven Companion')
  })
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store && tab.store.doc.lineage === 'unproven-companion'
  })).toBe(true)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'sink'),
  )).toBe(true)
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('synthetic companion compile failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'synthetic-unproven-companion' }
    const store = app.store as unknown as {
      register(execution: { connection: string; prompt: string }, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: { source: { state: 'done', outputs: { out: { typeId: 'INT', value: 512 } } } },
    })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  })

  const companions = () => page.evaluate(() => structuredClone((window.__dinksterTest!.renderer as any).companions))
  await expect.poll(companions).toEqual({ sink: { width: { value: 512 } } })
  const geometry = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'sink')!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.inputId === 'width')!
    return { nodeWidth: node.layout.width, rowY: row.y, rowHeight: row.height, inset: row.inset }
  })
  const expectedGeometry = await geometry()
  const revisionBefore = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'source', inputId: 'value', value: 513 },
    })
  })
  await expect.poll(companions).toEqual({ sink: { width: { value: 512, stale: true } } })
  expect(await geometry()).toEqual(expectedGeometry)
  const revisionAfterEdit = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

  const proxy = page.getByTestId('canvas-widget-a11y')
    .filter({ has: page.getByText('Unproven Sink, width', { exact: true }) })
  await proxy.focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('From an earlier run, may have changed: 512')
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 640')
  expect(await proxy.evaluate((element) => getComputedStyle(element.parentElement!).pointerEvents)).toBe('none')

  const point = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'sink')!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.inputId === 'width')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  })
  await proxy.blur()
  await page.mouse.move(1, 1)
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await page.mouse.move(point.x, point.y)
  await expect(page.getByTestId('app-tooltip')).toContainText('From an earlier run, may have changed: 512')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revisionAfterEdit)
  expect(revisionAfterEdit).toBe(revisionBefore + 1)

  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1.5 }))
  const screenshotPath = testInfo.outputPath('stale-unproven-companion-dpr-zoom.png')
  await page.screenshot({ path: screenshotPath, animations: 'disabled' })
  await testInfo.attach('stale-unproven-companion-dpr-zoom', {
    path: screenshotPath,
    contentType: 'image/png',
  })
  await page.mouse.move(1, 1)
  await proxy.focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('From an earlier run, may have changed: 512')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error('updated companion compile failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'updated-companion' }
    const store = app.store as unknown as {
      register(execution: { connection: string; prompt: string }, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: { source: { state: 'done', outputs: { out: { typeId: 'INT', value: 1024 } } } },
    })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  })
  await expect.poll(companions).toEqual({ sink: { width: { value: 1024 } } })
  await page.screenshot({ path: testInfo.outputPath('updated-companion-tooltip.png') })
  await expect(proxy).toBeFocused()
  await expect(page.getByTestId('app-tooltip')).toContainText('From wire: 1024')
  await expect(page.getByTestId('app-tooltip')).not.toContainText('From an earlier run, may have changed: 512')
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 640')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.mirrorPreviews', false))
  await expect(proxy).toBeFocused()
  await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
})

test('single-line STRING commits, cancels, and accepts empty string', async ({ page }) => {
  await openEditor(page, 'title'); let input = page.getByTestId('widget-editor').locator('input')
  await input.fill('new title'); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await openEditor(page, 'title'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill('cancelled'); await input.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBe('new title')
  await openEditor(page, 'title'); input = page.getByTestId('widget-editor').locator('input')
  await input.fill(''); await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.title).toBe('')
})

test('Queue honors shortcut settings in field, color, list, multiline and save target editors', async ({
  page,
}, info) => {
  test.setTimeout(120_000)
  await page.route(/\/api\/mounts(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        activeOutputMount: 'output',
        mountChangesAllowed: false,
        mounts: [{ id: 'output', mode: 'readwrite', state: 'ready' }],
      },
    }),
  )
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      {
        type: 'ShortcutSave',
        displayName: 'Save',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [
          {
            kind: 'input',
            id: 'target',
            type: { kind: 'concrete', name: 'SAVE_TARGET' },
            optional: false,
            widget: {
              widgetType: 'SAVE_TARGET',
              options: {},
              default: { mount: 'output', prefix: 'before' },
            },
          },
        ],
      },
    ])
    const doc = app.activeTab()!.store.doc
    await app.openDocument(
      {
        ...doc,
        lineage: 'shortcut-editors',
        graphs: {
          ...doc.graphs,
          g0: {
            ...doc.graphs.g0!,
            nodes: {
              widgets: doc.graphs.g0!.nodes.widgets!,
              save: { id: 'save', type: 'ShortcutSave', values: {} },
            },
          },
        },
        view: {
          ...doc.view,
          graphs: {
            g0: {
              nodes: {
                widgets: { position: { x: 40, y: 60 } },
                save: { position: { x: 440, y: 60 } },
              },
            },
          },
        },
      } as never,
      'Shortcut editors',
    )
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    const queued: unknown[] = []
    ;(window as any).shortcutQueued = queued
    // Queue waits for accepted background edits before compiling its document.
    ;(app.commands.get('workflow.queue') as { run: () => void }).run =
      async () => {
        await app.settleWorkflow(app.activeTab()!)
        const nodes = app.activeTab()!.store.doc.graphs.g0!.nodes
        queued.push(
          JSON.parse(
            JSON.stringify({
              widgets: nodes.widgets!.values,
              save: nodes.save!.values,
            }),
          ),
        )
      }
  })
  const count = () =>
    page.evaluate(() => (window as any).shortcutQueued.length as number)
  await page.waitForFunction(() =>
    window
      .__dinksterTest!.renderer!.getScene()
      .nodes.some((node) => node.id === 'save'),
  )
  const settle = () =>
    page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
    })
  const close = async () => {
    await page
      .getByTestId('graph-canvas')
      .click({ position: { x: 950, y: 600 } })
    await settle()
  }
  for (const mode of ['default', 'rebound', 'unbound'] as const) {
    {
      await page.getByTestId('settings-button').click()
      const settings = page.getByRole('dialog', {
        name: 'Settings',
        exact: true,
      })
      await settings
        .getByRole('combobox', { name: 'Search settings', exact: true })
        .fill('workflow.queue')
      const row = settings.locator('[data-command-id="workflow.queue"]')
      const capture = row.locator('[data-shortcut-capture]')
      // Remove both Ctrl and Meta defaults through Settings, rather than changing storage.
      while (
        mode !== 'default' &&
        (await capture.count()) > 0 &&
        (await row.locator('.dinkster-setting-none').count()) === 0
      ) {
        await capture.first().click({ button: 'right' })
        await page
          .getByRole('menuitem', { name: 'Remove shortcut', exact: true })
          .click()
      }
      if (mode === 'rebound') {
        await capture.click()
        await page.keyboard.press('Alt+q')
        await expect(capture).toHaveAttribute('aria-label', /alt\+q$/)
      } else if (mode === 'unbound')
        await expect(row.locator('.dinkster-setting-none')).toHaveText('None')
      await page.screenshot({ path: info.outputPath(`queue-${mode}.png`) })
      await page
        .getByRole('button', { name: 'Close Settings', exact: true })
        .click()
    }
    for (const kind of ['title', 'color', 'choice', 'notes', 'target']) {
      const open = async () => {
        if (kind === 'target') {
          const box = page.locator(
            '.node-editor-space-overlay[data-node-id="save"] .dinkster-canvas-target-box',
          )
          if ((await box.count()) === 0)
            await unfoldNodeEditor(page, 'save', 'target')
          const input = box.getByRole('textbox', { name: 'name', exact: true })
          await expect(input).toBeVisible()
          return input
        }
        await openEditor(page, kind)
        const input =
          kind === 'notes'
            ? page.getByTestId('widget-editor').locator('textarea')
            : kind === 'choice'
              ? listFilter(page)
              : page.locator('.widget-in-row-field input')
        await expect(input).toBeVisible()
        return input
      }
      let input = await open()
      const before = await count()
      if (mode !== 'default') {
        await input.press('Control+Enter')
        await settle()
        expect(await count(), `${mode} ${kind}: old Ctrl chord`).toBe(before)
        await close()
        input = await open()
        await input.press('Meta+Enter')
        await settle()
        expect(await count(), `${mode} ${kind}: old Meta chord`).toBe(before)
        await close()
        input = await open()
      }
      const draft = kind === 'color' ? '#abcdef' : `${mode}-${kind}`
      const storedChoice = (await activeDoc(page)).graphs.g0!.nodes.widgets!
        .values.choice
      if (kind === 'choice') await input.press('ArrowDown')
      else await input.fill(draft)
      await input.press(mode === 'default' ? 'Control+Enter' : 'Alt+q')
      if (mode === 'unbound') {
        await settle()
        expect(await count(), `${kind}: unbound replacement`).toBe(before)
      } else {
        await expect
          .poll(count, {
            message: `${mode} ${kind}: queues once after storing`,
          })
          .toBe(before + 1)
        const queued = await page.evaluate(() =>
          (window as any).shortcutQueued.at(-1),
        )
        if (kind === 'target')
          expect(queued.save.target).toEqual({ mount: 'output', prefix: draft })
        else if (kind === 'choice')
          expect(queued.widgets.choice).toEqual(storedChoice)
        else expect(queued.widgets[kind]).toBe(draft)
      }
      await close()
      if (mode === 'default') {
        input = await open()
        await input.press('Meta+Enter')
        await expect
          .poll(count, { message: `${kind}: default Meta chord` })
          .toBe(before + 2)
        await close()
      }
    }
  }
})

for (const direction of ['in', 'out'] as const) test(`Save target remount preserves multiline editing on zoom ${direction}`, async ({ page }, info) => {
  await page.route('/api/mounts*', (route) => route.fulfill({ json: {
    activeOutputMount: 'output', mountChangesAllowed: false,
    mounts: [{ id: 'output', mode: 'readwrite', state: 'ready' }],
  } }))
  await page.evaluate(async (direction) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FocusSaveVideo', displayName: 'Save Video', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'target', type: { kind: 'concrete', name: 'SAVE_TARGET' }, optional: false,
        widget: { widgetType: 'SAVE_TARGET', options: { suffix: '.mp4' }, default: { mount: 'output', prefix: 'video' } } }],
    }])
    const doc = JSON.parse(JSON.stringify(app.activeTab()!.store.doc))
    doc.graphs.g0.nodes.save = { id: 'save', type: 'FocusSaveVideo', values: {} }
    doc.view.graphs.g0.nodes.save = { position: { x: direction === 'out' ? 1700 : 700, y: 100 }, editors: { target: { unfolded: true } } }
    await app.openDocument(doc, 'Save target focus lead')
    app.dock.setOpen('right', false)
    app.settings.set('canvas.detailMode', 'fixed')
    app.settings.set('canvas.detailMinPercent', 30)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    await app.settleWorkflow(app.activeTab()!)
  }, direction)
  const save = page.locator('.node-editor-space-overlay[data-node-id="save"]')
  if (direction === 'in') await expect(save).toBeVisible()
  else await expect(save).toHaveCount(0)
  await openEditor(page, 'notes')
  const field = page.locator('[data-editor-surface="in-node"] textarea')
  await expect(field).toBeFocused()
  const stored = (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes
  const draft = Array.from({ length: 40 }, (_, index) => `Draft line ${index}: uncommitted multiline text`).join('\n')
  await field.fill(draft)
  await field.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(307, 319, 'backward')
    el.scrollTop = 80
  })
  if (direction === 'in') {
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 200, scale: 0.25 }))
    await expect(save).toHaveCount(0)
    await expect(field).toBeFocused()
  }
  const editing = () => field.evaluate((el: HTMLTextAreaElement) => ({
    value: el.value, start: el.selectionStart, end: el.selectionEnd,
    direction: el.selectionDirection,
  }))
  const before = await editing()
  await page.screenshot({ path: info.outputPath('before-save-remount.png') })
  const canvas = await page.getByTestId('graph-canvas').boundingBox()
  await page.mouse.move(canvas!.x + (direction === 'in' ? 220 : 450), canvas!.y + (direction === 'in' ? 220 : 400))
  for (let step = 0; step < 3; step++) {
    const beforeScale = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport().scale)
    await page.mouse.wheel(0, direction === 'in' ? -150 : 150)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport().scale)).not.toBe(beforeScale)
    await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer as unknown as { isScaleChanging(): boolean }).isScaleChanging())).toBe(false)
    await expect(field).toBeFocused()
    expect(await editing()).toEqual(before)
    expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toEqual(stored)
  }
  await expect(save).toBeVisible()
  await page.screenshot({ path: info.outputPath('after-save-remount.png') })
  // Type during the next wheel animation: input must stay in the same draft.
  await page.mouse.wheel(0, direction === 'in' ? -150 : 150)
  await page.keyboard.type(' continuing')
  await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer as unknown as { isScaleChanging(): boolean }).isScaleChanging())).toBe(false)
  const expected = draft.slice(0, 307) + ' continuing' + draft.slice(319)
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(expected)
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([318, 318])
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toEqual(stored)
  const viewport = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  const scroll = await field.evaluate((el: HTMLTextAreaElement) => el.scrollTop)
  await field.hover()
  await page.mouse.wheel(0, 150)
  await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => el.scrollTop)).toBeGreaterThan(scroll)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())).toEqual(viewport)
  await expect(field).toBeFocused()
  // Ordinary blur still commits, once, and Undo still restores the stored value.
  await page.mouse.click(canvas!.x + 20, canvas!.y + canvas!.height - 20)
  await expect(field).toHaveCount(0)
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toBe(expected)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toEqual(stored)
})

test('multiline STRING preserves newlines, modifier-Enter commits, and Escape cancels', async ({ page }) => {
  await openEditor(page, 'notes'); let textarea = page.getByTestId('widget-editor').locator('textarea')
  await expect(textarea).toBeVisible(); await textarea.fill('line one\nline two'); await textarea.press('Control+Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toBe('line one\nline two')
  await openEditor(page, 'notes'); textarea = page.getByTestId('widget-editor').locator('textarea')
  await textarea.fill('discard'); await textarea.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.notes).toBe('line one\nline two')
})

test('BOOLEAN toggles once per click and one undo restores it', async ({ page }) => {
  await openEditor(page, 'enabled')
  await expect(page.getByTestId('widget-modal-surface')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.enabled).toBe(true)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.enabled).toBeUndefined()
})

test('COLOR stores a normalized code, keeps the stored color for text that is not a color, undoes once, and cancels', async ({ page }) => {
  const value = async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.color
  const input = page.locator('.widget-in-row-field input')
  await openEditor(page, 'color')
  await expect(input).toHaveValue('#11223380')
  await input.fill('#00FF33')
  await input.press('Enter')
  await expect(input).toHaveCount(0)
  expect(await value()).toBe('#00ff33')

  await page.keyboard.press('Control+z')
  expect(await value()).toBeUndefined()

  await openEditor(page, 'color')
  await input.fill('Not-A-Normalized-Color')
  await input.press('Enter')
  await expect(input).toHaveCount(0)
  expect(await value()).toBeUndefined()

  await openEditor(page, 'color')
  await input.fill('#abcdef')
  await input.press('Escape')
  await expect(input).toHaveCount(0)
  expect(await value()).toBeUndefined()
})

test('static COMBO list in the row filters, navigates folders, cancels, and handles no options', async ({ page }, testInfo) => {
  await openEditor(page, 'choice')
  let search = listFilter(page)
  await expect(search).toHaveAttribute('aria-label', 'choice')
  await search.fill('be')
  await expect(listOptions(page)).toContainText('Detailed decoder')
  await listOptions(page).dispatchEvent('click')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.choice).toBe('dinkster.beta')

  const point = await rowPoint(page, 'choice')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const reset = page.locator('[data-item-id="core.widget.reset"]')
  await expect(reset).toContainText('Reset to default')
  await expect(reset).not.toHaveClass(/disabled/)
  await reset.click()
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.choice).toBe('dinkster.alpha')

  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.choice).toBe('dinkster.beta')
  await page.keyboard.press('Control+y')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(page.locator('[data-item-id="core.widget.reset"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('context-menu')).not.toBeVisible()

  await openEditor(page, 'choice')
  await expect(listOptions(page).nth(1)).toContainText('Detailed decoder')
  const rootScreenshot = testInfo.outputPath('structured-combo-root.png')
  await page.screenshot({ path: rootScreenshot, animations: 'disabled' })
  await testInfo.attach('structured-combo-root', { path: rootScreenshot, contentType: 'image/png' })
  await listOptions(page).and(page.locator('[data-kind=folder]')).dispatchEvent('click')
  await listOptions(page).and(page.locator('[data-kind=folder]')).dispatchEvent('click')
  await expect(listOptions(page).and(page.locator('[data-kind=back]'))).toHaveCount(1)
  await expect(listOptions(page).and(page.locator('[data-kind=option]'))).toContainText('Advanced solver')
  const screenshotPath = testInfo.outputPath('structured-combo-folder.png')
  await page.screenshot({ path: screenshotPath, animations: 'disabled' })
  await testInfo.attach('structured-combo-folder', { path: screenshotPath, contentType: 'image/png' })
  await listOptions(page).and(page.locator('[data-kind=option]')).dispatchEvent('click')
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.widgets!.values.choice).toBe('dinkster.gamma')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.locator('[data-item-id="core.widget.reset"]').click()

  await openEditor(page, 'choice'); search = listFilter(page); await search.fill('gamma'); await search.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.widgets!.values.choice).toBe('dinkster.alpha')
  await openEditor(page, 'empty')
  await expect(page.locator('[data-editor-surface="in-row-list"] .dinkster-canvas-list-empty')).toHaveText('No options available')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
})

test('huge COMBO lists render a capped window with paging rows and still commit from the full list', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'HugeComboTest', displayName: 'Huge Combo', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'choice', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
        widget: {
          widgetType: 'COMBO',
          options: { options: Array.from({ length: 1200 }, (_, index) => `option-${index}`) },
          default: 'option-600',
        },
      }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'huge-combo', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        huge: { id: 'huge', type: 'HugeComboTest', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { huge: { position: { x: 100, y: 100 } } } } } },
    }, 'Huge Combo')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.getByTestId('graph-canvas').focus()
  const point = await nodeRowPoint(page, 'huge', 'choice')
  await page.mouse.click(point.x, point.y)

  // The 1200-entry list renders a capped window around the deep default.
  const active = page.locator('[data-editor-surface="in-row-list"] [role=option][data-active=true]')
  const pages = page.locator('[data-editor-surface="in-row-list"] .dinkster-canvas-list-page')
  await expect(listOptions(page)).toHaveCount(300)
  await expect(active).toHaveText('option-600')
  await expect(pages).toHaveText(['450 earlier options', '450 more options - type to narrow'])
  const screenshotPath = testInfo.outputPath('huge-combo-window.png')
  await page.screenshot({ path: screenshotPath, animations: 'disabled' })
  await testInfo.attach('huge-combo-window', { path: screenshotPath, contentType: 'image/png' })

  // Paging jumps the highlight across the window boundary.
  await pages.last().dispatchEvent('click')
  await expect(active).toHaveText('option-750')
  await expect(listOptions(page)).toHaveCount(300)

  // Narrowing below the cap renders every match without paging rows.
  await listFilter(page).fill('option-99')
  await expect(listOptions(page)).toHaveCount(11)
  await expect(pages).toHaveCount(0)

  // Enter commits the highlighted option from the full filtered list.
  await listFilter(page).press('ArrowDown')
  await listFilter(page).press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await expect.poll(async () => (await activeDoc(page)).graphs.g0!.nodes.huge!.values.choice).toBe('option-990')
})

test('a click on a wired row whose value is known only after a run explains it, and opens no field', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'MeasureTest', displayName: 'Measure', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'radius', type: { kind: 'concrete', name: 'INT' } }],
      },
      {
        type: 'SoftenTest', displayName: 'Soften', category: 'test', source: 'v3', isOutputNode: false,
        body: [{
          kind: 'input', id: 'radius', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: { min: 0, max: 64 }, default: 4 },
        }],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'known-after-run', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          measure: { id: 'measure', type: 'MeasureTest', values: {} },
          soften: { id: 'soften', type: 'SoftenTest', values: { radius: 12 } },
        },
        links: { l1: { id: 'l1', from: { node: 'measure', port: 'radius' }, to: { node: 'soften', port: 'radius' } } },
        nets: {}, reroutes: {}, nextOrdinal: 3,
      } },
      view: { graphs: { g0: { nodes: { measure: { position: { x: 100, y: 100 } }, soften: { position: { x: 420, y: 100 } } } } } },
    } as never, 'Known after a run')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const note = page.getByTestId('row-focus')
  const radius = await nodeRowPoint(page, 'soften', 'radius')
  await page.mouse.click(radius.x, radius.y)
  await expect(note).toContainText('Not known until it runs')
  await expect(note).toContainText('Stored (used when disconnected): 12')
  await expect(page.locator('.widget-in-row-field')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('wired-unknown-note-dark.png') })
  await page.keyboard.press('Escape')
  await expect(note).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.soften!.values.radius).toBe(12)
  await page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Soften, radius' }).focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('Stored (used when disconnected): 12')
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'soften')!
    const viewport = renderer.getViewport()
    const left = canvas.left + node.x * viewport.scale + viewport.x
    const right = left + node.layout.width * viewport.scale
    const tip = document.querySelector('[data-testid=app-tooltip]')!.getBoundingClientRect()
    return Math.min(Math.abs(tip.right + 8 - left), Math.abs(tip.left - 8 - right))
  })).toBeLessThan(1)
})
