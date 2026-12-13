import { describe, expect, it } from 'vitest'
import { outputRowKey, PROBLEM_ERROR_BADGE, PROBLEM_WARNING_BADGE, type BadgePlacement, type SceneNode } from '@dinkster/canvas'
import { asGraphDefId, asLineageId, asNodeId, diag, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { problemBoxPlacement } from '@dinkster/canvas'
import { problemBoxLines, problemBoxRows, runtimeProblemBoxLines } from '../src/problem-box.js'
import { problemFields } from '../src/problem-fields.js'
import type { NodeProblemLine } from '../src/problem-display.js'

const widget = (key: string, y: number) => ({ kind: 'widget', y, height: 20, inset: 8, inputId: key, valueKey: key, label: key, type: { kind: 'concrete', name: 'INT' } })
const node = {
  id: 'gen',
  x: 100,
  y: 50,
  layout: {
    height: 140,
    width: 200,
    pins: [],
    rows: [
      { kind: 'ports', y: 30, height: 20, input: { portId: 'model', label: 'model', type: { kind: 'concrete', name: 'MODEL' } }, output: { portId: 'image', label: 'IMAGE', type: { kind: 'concrete', name: 'IMAGE' } } },
      widget('width', 50),
      widget('height', 70),
      widget('steps', 90),
    ],
  },
} as unknown as SceneNode

const line = (kind: 'error' | 'warning', code: string, row?: string): NodeProblemLine => ({
  kind,
  diagnostic: diag(kind, 'compile', code, `${code} message`),
  ...(row === undefined ? {} : { row }),
})

describe('problemBoxLines', () => {
  it('shows ordinary Python warning messages without changing their full log lines', () => {
    const logs = [
      { origin: 'stderr' as const, message: 'WARNING:root:The source image has no color profile.' },
      { origin: 'stderr' as const, message: 'WARNING:outside.pack:The source image is smaller than requested.' },
      { origin: 'stderr' as const, message: 'ERROR:outside.pack:Could not read metadata: missing profile.' },
      { origin: 'stderr' as const, message: 'CRITICAL:outside.pack:Metadata unavailable.' },
      { origin: 'stderr' as const, message: 'A plain stderr warning: keep this colon.' },
      { origin: 'logging' as const, message: 'WARNING:root:This is the structured message itself.' },
      { origin: 'stdout' as const, message: 'WARNING:outside.pack:This is printed text.' },
    ].map((entry, seq) => ({ ...entry, seq, timestamp: 1, level: 'warning' as const }))
    const original = logs.map((entry) => entry.message)
    expect(runtimeProblemBoxLines([], logs, 'warning', []).map((line) => line.message)).toEqual([
      'The source image has no color profile.',
      'The source image is smaller than requested.',
      'Could not read metadata: missing profile.',
      'Metadata unavailable.',
      ...original.slice(4),
    ])
    expect(logs.map((entry) => entry.message)).toEqual(original)
  })

  it('names file inputs with their content pin kind in the Problems panel', () => {
    const schema: NodeSchema = {
      type: 'MediaFiles', displayName: 'Media files', category: 'test', source: 'v3', isOutputNode: false,
      body: ['IMAGE', 'VIDEO'].map((name) => ({
        kind: 'input', id: name.toLowerCase(), type: { kind: 'union', names: ['ASSET', name] }, optional: false,
        fileReader: { nodeType: 'Reader', input: 'file', output: 'content' },
      })),
    }
    const document: WorkflowDocument = {
      format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('media-files'), root: asGraphDefId('g'),
      graphs: { g: { id: asGraphDefId('g'), name: 'Files', nodes: { files: { id: asNodeId('files'), type: schema.type, values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g: { nodes: {} } } },
    }
    const problems = ['image', 'video'].map((row) => line('error', 'compile.input.missing', row))
    const fields = problemFields({ document, schemas: new Map([[schema.type, schema]]),
      groups: [{ key: 'files', graphId: 'g', nodeId: 'files', lines: problems }] })
    expect(problemBoxLines(problems, fields.get('files')!.rows, (row) => row).map((entry) => entry.rowName)).toEqual([
      { kind: 'input', text: 'image', type: 'IMAGE' },
      { kind: 'input', text: 'video', type: 'VIDEO' },
    ])
  })

  it('offers replacement only for the declared secret the service rejected', () => {
    const rows = [
      { key: 'credential', name: 'Service', field: true, secret: true },
      { key: 'width', name: 'Width', field: true },
    ]
    const failure = (inputId: string) => diag('error', 'runtime', 'runtime.execution', 'The service refused this secret.', {
      runtime: { exceptionType: 'execution', exceptionMessage: 'The service refused this secret.', traceback: [],
        hints: [{ code: 'secret-rejected', message: 'The service refused this secret.', inputId }] },
    })
    const [secret, ordinary, unknown] = runtimeProblemBoxLines([
      failure('credential'), failure('width'), failure('missing'),
    ], [], 'error', rows)
    expect(secret).toMatchObject({ row: 'credential', actions: ['replace-secret', 'show-log', 'dismiss-run'] })
    expect(ordinary?.actions).toEqual(['show-log', 'dismiss-run'])
    expect(unknown?.actions).toEqual(['show-log', 'dismiss-run'])
    const panel = problemBoxLines(['credential', 'width', 'missing'].map((inputId) => ({
      kind: 'error', diagnostic: failure(inputId),
    })), rows, (row) => row)
    expect(panel.find((entry) => entry.actions.includes('replace-secret'))).toMatchObject({
      row: 'credential', rowName: { kind: 'input', text: 'Service' }, actions: ['replace-secret'],
    })
    expect(panel.filter((entry) => entry.actions.includes('replace-secret'))).toHaveLength(1)
  })

  it('offers Trust this machine on a machine refusal only when the engine says the person may', () => {
    const rows = [{ key: 'credential', name: 'Image host', field: true, secret: true }]
    const refusal = (action?: string): NodeProblemLine => ({
      kind: 'error', row: 'credential',
      diagnostic: diag('error', 'validation', 'validation.machine-not-trusted', 'RipperPC is not trusted to use the secret "image-host".', {
        data: { inputId: 'credential', machine: 'RipperPC', ...(action === undefined ? {} : { action }) },
      }),
    })
    expect(problemBoxLines([refusal('Trust this machine')], rows, (row) => row)[0]).toMatchObject({
      row: 'credential', rowName: { kind: 'input', text: 'Image host' }, message: 'RipperPC is not trusted to use the secret "image-host".',
      actions: ['trust-machine'],
    })
    expect(problemBoxLines([refusal()], rows, (row) => row)[0]).toMatchObject({ row: 'credential', rowName: { kind: 'input', text: 'Image host' }, actions: [] })
  })

  it('names a solver row once while retaining its identity and field action', () => {
    const problem: NodeProblemLine = {
      kind: 'warning', row: 'width',
      diagnostic: diag('warning', 'schema', 'solve.linkMismatch', 'Generate image: Width needs a whole number, but Load image sends an image.', {
        data: { nodeMessage: 'Width needs a whole number, but Load image sends an image.' },
      }),
    }
    const [shown] = problemBoxLines([problem], problemBoxRows(node), (row) => row, () => 'Panel-only text')
    expect(shown).toMatchObject({
      row: 'width', message: 'Width needs a whole number, but Load image sends an image.',
      kind: 'warning', actions: ['edit-field'], problem,
    })
    expect(shown?.rowName).toBeUndefined()
  })

  it('names the field of a declared fix even when its message does not name it', () => {
    for (const message of ['Width must be at most 4.', 'Could not apply this fix. The workflow changed.']) {
      const problem: NodeProblemLine = {
        kind: 'warning', row: 'width',
        diagnostic: diag('warning', 'compile', 'node.rule.failed', `Generate image: ${message}`, {
          data: { nodeMessage: message, rule: 0, fields: ['width'], hasFix: true },
        }),
      }
      expect(problemBoxLines([problem], problemBoxRows(node), (row) => row)[0]).toMatchObject({
        row: 'width', rowName: { kind: 'input', text: 'width', type: 'INT' }, message,
      })
    }
  })

  it('lists the whole node first, then rows top to bottom, strongest first on a row', () => {
    const lines = problemBoxLines([
      line('warning', 'steps.max', 'steps'),
      line('warning', 'width.inferred', 'width'),
      line('error', 'height.positive', 'height'),
      line('error', 'width.positive', 'width'),
      line('warning', 'output.unused', outputRowKey('image')),
      line('error', 'rule.two-fields'),
    ], problemBoxRows(node), (row) => row)
    expect(lines.map((entry) => [entry.rowName ?? null, entry.problem.diagnostic.code])).toEqual([
      [null, 'rule.two-fields'],
      [{ kind: 'output', text: 'IMAGE', type: 'IMAGE' }, 'output.unused'],
      [{ kind: 'input', text: 'width', type: 'INT' }, 'width.positive'],
      [{ kind: 'input', text: 'width', type: 'INT' }, 'width.inferred'],
      [{ kind: 'input', text: 'height', type: 'INT' }, 'height.positive'],
      [{ kind: 'input', text: 'steps', type: 'INT' }, 'steps.max'],
    ])
  })

  it('names a row inside its member box by its full name', () => {
    const boxed = {
      ...node,
      layout: { ...node.layout, rows: [
        { kind: 'widget', y: 30, height: 20, inset: 8, inputId: 'loras.lora0.name', valueKey: 'loras.lora0.name', label: 'name', name: 'lora 1 name', type: { kind: 'concrete', name: 'STRING' } },
        { kind: 'ports', y: 50, height: 20, input: { portId: 'loras.lora0.clip', label: 'clip', name: 'lora 1 clip', type: { kind: 'concrete', name: 'CLIP' } } },
      ] },
    } as unknown as SceneNode
    expect(problemBoxRows(boxed).map((row) => row.name)).toEqual(['lora 1 name', 'lora 1 clip'])
  })

  it('offers Edit field only on a field and Locate or replace for a missing asset', () => {
    const missing: NodeProblemLine = {
      kind: 'warning',
      row: 'width',
      diagnostic: diag('warning', 'validation', 'asset.availability.missing', 'missing', { data: { input: 'width', digest: 'abc' } }),
    }
    const lines = problemBoxLines([
      line('error', 'model.required', 'model'),
      line('error', 'height.positive', 'height'),
      missing,
      line('error', 'rule.whole'),
    ], problemBoxRows(node), (row) => row)
    expect(lines.map((entry) => [entry.problem.diagnostic.code, entry.actions])).toEqual([
      ['rule.whole', []],
      ['model.required', []],
      ['asset.availability.missing', ['locate-asset']],
      ['height.positive', ['edit-field']],
    ])
  })

  it('keeps a line whose row is not drawn now, after the drawn rows, under its own name', () => {
    const lines = problemBoxLines([line('error', 'hidden.bad', 'denoise'), line('warning', 'steps.max', 'steps')],
      problemBoxRows(node), (row) => `name of ${row}`)
    expect(lines.map((entry) => entry.rowName?.text)).toEqual(['steps', 'name of denoise'])
  })
})

describe('problemBoxPlacement', () => {
  it('hangs below the node and its lowest tab, at least its tabs wide, at screen scale', () => {
    const tab = (x: number, y: number, height: number, badge = PROBLEM_ERROR_BADGE) =>
      ({ x, y, width: 40, height, badge, compact: false }) as BadgePlacement
    const at = problemBoxPlacement(node, [tab(100, 190, 16), tab(144, 192, 18, PROBLEM_WARNING_BADGE)], { x: 10, y: -20, scale: 2 }, 1200)
    // The tabs reach from the node's left edge at 100 to 184, so the box is at least 84 * 2 wide.
    expect(at).toEqual({ x: 100 * 2 + 10, y: 210 * 2 - 20 + 4, maxWidth: 400, minWidth: 84 * 2 })
    const nodeBottomOnScreen = (50 + 140) * 2 - 20
    expect(at!.y).toBeGreaterThan(nodeBottomOnScreen)
  })

  it('limits the box by the screen, not the node or the zoom, and draws none once tabs are not drawn', () => {
    // A narrow node zoomed out and a wide node zoomed in have the same limit.
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 0.6 }, 1200)?.maxWidth).toBe(400)
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 3 }, 1200)?.maxWidth).toBe(400)
    // A pane narrower than 400 + 2 * 16 keeps 16 px at each side.
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 1 }, 300)?.maxWidth).toBe(268)
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 0.3 }, 1200)).toBeDefined()
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 0.29 }, 1200)).toBeUndefined()
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 0.6 }, 1200, 0.6)).toBeDefined()
    expect(problemBoxPlacement(node, [], { x: 0, y: 0, scale: 0.5 }, 1200, 0.6)).toBeUndefined()
  })
})
