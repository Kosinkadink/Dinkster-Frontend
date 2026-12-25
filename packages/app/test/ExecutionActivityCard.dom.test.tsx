import { asConnectionId, asLineageId, asPromptId, type CompileArtifact } from '@dinkster/core'
import type { ExecutionState } from '@dinkster/client'
import { describe, expect, it } from 'vitest'
import { executionProgress } from '../src/ExecutionActivityCard.js'

const entry = (over: Partial<ExecutionState> = {}): ExecutionState => ({
  ref: { connection: asConnectionId('backend-long-identity'), prompt: asPromptId('prompt-long-identity') },
  key: 'backend-long-identity:prompt-long-identity',
  artifact: {
    snapshot: { lineage: asLineageId('lineage-long-identity') },
    scope: { kind: 'partial' },
    prompt: { done: {}, cached: {}, active: {}, failed: {} },
  } as unknown as CompileArtifact,
  status: 'running',
  nodes: {
    done: { state: 'done' }, cached: { state: 'cached' },
    active: { state: 'running', value: 0.42 }, failed: { state: 'error' },
  },
  regions: {}, outputs: {}, artifacts: [], artifactsHydrated: false, previews: {},
  activities: [], errors: [{ message: 'failed node' }], queuedAt: 1, ...over,
} as unknown as ExecutionState)

describe('executionProgress', () => {
  it('weights completed, cached, and concurrent active work without counting skipped nodes', () => {
    const current = entry({
      nodes: {
        done: { state: 'done' }, cached: { state: 'cached' }, skipped: { state: 'skipped' },
        active: { state: 'running', value: 0.25 }, parallel: { state: 'running', value: 1.5 },
        invalid: { state: 'running', value: -0.5 },
      },
      artifact: {
        ...entry().artifact,
        prompt: Object.fromEntries(['done', 'cached', 'skipped', 'active', 'parallel', 'invalid'].map((id) => [id, {}])),
      } as unknown as CompileArtifact,
    })
    expect(executionProgress(current)).toEqual({ finished: 2, total: 6, value: 3.25 / 6, node: 0.25 })
  })

  it('uses region expansion counts and stays indeterminate until out-of-order expansion arrives', () => {
    const artifact = {
      ...entry().artifact,
      prompt: {},
      dinksterGraph: {
        nodes: {
          root: { nodeType: 'Root', inputs: {} },
          region: { region: {
            kind: 'repeat', ports: {}, inputs: {},
            body: { nodes: { body: { nodeType: 'Body', inputs: {} } } }, outputs: {},
          } },
        },
      },
    } as unknown as CompileArtifact
    const nodes = {
      root: { state: 'cached' as const },
      'region[0]/body': { state: 'done' as const },
      'region[1]/body': { state: 'running' as const, value: 0.5 },
      'unknown-runtime-node': { state: 'done' as const },
    }
    expect(executionProgress(entry({ artifact, nodes, regions: {} }))).toBeUndefined()
    expect(executionProgress(entry({
      artifact, nodes, regions: { region: { kind: 'repeat', binding: 'zip', iterations: 2 } },
    }))).toEqual({ finished: 2, total: 3, value: 2.5 / 3, node: 0.5 })
    const untilArtifact = {
      ...artifact,
      dinksterGraph: { nodes: {
        root: { nodeType: 'Root', inputs: {} },
        region: { region: {
          kind: 'repeat', ports: {}, inputs: {},
          body: { nodes: { body: { nodeType: 'Body', inputs: {} } } }, outputs: {},
        } },
      } },
    } as unknown as CompileArtifact
    expect(executionProgress(entry({
      artifact: untilArtifact, nodes, regions: { region: { kind: 'repeat', binding: 'zip', iterations: null } },
    }))).toBeUndefined()
    expect(executionProgress(entry({
      artifact: untilArtifact, nodes,
      regions: { region: { kind: 'repeat', binding: 'zip', iterations: null, finishedIterations: 2 } },
    }))).toEqual({ finished: 2, total: 3, value: 2.5 / 3, node: 0.5 })
  })
})
