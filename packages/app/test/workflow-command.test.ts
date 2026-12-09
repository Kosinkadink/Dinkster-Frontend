import { expect, it } from 'vitest'
import { loadDocument, type NodeSchema } from '@dinkster/core'
import { workflowCommand, type WorkflowCommandInput } from '../src/workflow-command.js'

it('leaves execution corrections alone for view changes but checks value changes', async () => {
  const schema: NodeSchema = { type: 'bounded', displayName: 'Bounded', category: 'test', source: 'v3', isOutputNode: false, body: [
    { kind: 'input', id: 'amount', optional: false, type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: { min: 0, max: 20, step: 4 }, default: 0 } },
  ] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'view-corrections', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      node: { id: 'node', type: 'bounded', values: { amount: 14 } },
    }, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: { root: { nodes: { node: { position: { x: 40, y: 80 } } } } } },
  }).document!
  const input: WorkflowCommandInput = { document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [], analyzeEdit: true, checkNumbers: true,
    invocation: { command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['node'], collapsed: true } },
  }
  const view = await workflowCommand(input)
  expect(view.ok).toBe(true)
  expect(view.analysis).toEqual({ parts: [], beforeNumberFixes: [], afterNumberFixes: [] })
  const value = await workflowCommand({ ...input, invocation: {
    command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'amount', value: 19 },
  } })
  expect(value.ok).toBe(true)
  expect(value.analysis?.beforeNumberFixes).toHaveLength(1)
  expect(value.analysis?.afterNumberFixes).toHaveLength(1)
})
