import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CollabHttpConnection, CollabRoutes, DinksterConnection, createCollabSession, credentialFetch } from '@dinkster/client'
import { asConnectionId, connectSharedSession, coreCommandRegistry, type SharedDocumentSession } from '@dinkster/core'
import { expect, test } from '../visual.js'

// The hosted native engine runs without sign-in, where delegations cannot be
// minted, so this spec starts its own engine with one static owner credential.
const NATIVE = new URL(process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765')
const PORT = Number(NATIVE.port) + 7
const BACKEND = `http://127.0.0.1:${PORT}`
const SCOPE = 'studio'
const OWNER_TOKEN = 'delegated-agents-live-owner'

test('each delegated agent is its own principal with its own switches', async () => {
  test.setTimeout(240_000)
  const generation = resolve(process.env['DINKSTER_E2E_GENERATION']!)
  const root = await mkdtemp(join(tmpdir(), 'dinkster-delegations-'))
  await writeFile(join(root, 'auth.toml'), `version = 1
[[tokens]]
token = "${OWNER_TOKEN}"
principalId = "owner"
[tokens.grants]
${SCOPE} = ["sessions:read", "sessions:write", "jobs:read", "jobs:submit", "settings:read", "assets:read"]
`)
  const python = join(generation, 'python/bin/python')
  const engine = spawn(python, [
    '-m', 'dinkster.serve', '--host', '127.0.0.1', '--port', String(PORT),
    '--generation', generation, '--library-root', join(root, 'library'),
    '--engine-state-root', join(root, 'state'), '--execution-cache-mode', 'memory',
    '--execution-python', python, '--auth', join(root, 'auth.toml'),
  ], { cwd: resolve(process.env['DINKSTER_E2E_DINKSTER_ROOT']!), env: { ...process.env, CUDA_VISIBLE_DEVICES: '' }, stdio: 'ignore' })
  // The engine and its workers write under root until the process is gone.
  const exited = new Promise<void>((done) => engine.once('exit', () => done()))
  const agents: SharedDocumentSession[] = []
  try {
    await expect.poll(async () => (await fetch(`${BACKEND}/api/health`).catch(() => undefined))?.status, { timeout: 180_000 }).toBe(200)
    const owner = new DinksterConnection({ id: asConnectionId('auth'), baseUrl: BACKEND, clientId: 'owner', token: OWNER_TOKEN })
    const session = await createCollabSession(
      new CollabRoutes({ baseUrl: BACKEND, fetchFn: credentialFetch({ token: OWNER_TOKEN }) }),
      { scope: SCOPE, documentId: 'delegated-agents-live', snapshot: {
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'delegated-agents-live', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'g', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: {} },
      } })

    // Two agents of one owner, each joining the session with its own delegation.
    const minted = await Promise.all(['First agent', 'Second agent'].map((displayName) =>
      owner.api.identity.createDelegation({ scope: SCOPE, displayName })))
    for (const [index, delegation] of minted.entries()) {
      const actorId = `agent-${index}`
      agents.push(await connectSharedSession(new CollabHttpConnection({
        baseUrl: BACKEND, sessionId: session.sessionId, actorId, token: delegation.token, actorKind: 'agent',
      }), coreCommandRegistry(), { actorId }))
    }
    const [first, second] = agents as [SharedDocumentSession, SharedDocumentSession]

    // The owner sees each agent by name and switches Edit documents off for the first only.
    const rows = await owner.api.identity.principals()
    const firstId = `agent:${minted[0]!.id}`
    expect(rows.filter((row) => row.ownerId === 'owner').map((row) => row.displayName).sort()).toEqual(['First agent', 'Second agent'])
    expect((await owner.api.identity.permissions(firstId, { edit: false }))['edit']).toBe(false)

    const add = (agent: SharedDocumentSession, x: number) => agent.dispatch({
      command: 'node.add', params: { graphId: agent.doc.root, type: 'dinkster.utilities.preview', position: { x, y: 0 } },
    })
    expect(add(second, 40).ok).toBe(true)
    await second.settle()
    expect(second.status.get()).toBe('live')
    expect(add(first, 80).ok).toBe(true)
    await expect.poll(() => first.status.get()).toBe('error')
    await expect.poll(() => Object.keys(second.doc.graphs[second.doc.root]!.nodes)).toEqual([expect.stringMatching(/agent-1$/)])
  } finally {
    for (const agent of agents) agent.close()
    engine.kill()
    await exited
    await rm(root, { recursive: true, force: true })
  }
})
