import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { asConnectionId, parseOccurrenceKey, registerCatalog, uuidv4 } from '@dinkster/core'
import english from './locales/en.json'
import { DinksterConnection, RequestFailure, workflowTransport } from '@dinkster/client'
import { savedWorkflow } from './saved-workflow.js'

async function main([action, file, engine, project, ...targets]: string[]) {
  if ((action !== 'check' && action !== 'run') || !file || !engine || !project?.trim())
    throw new Error('Expected check or run, a native workflow file, engine origin and project ID.')
  const url = new URL(engine)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:')))
    throw new Error('Use an HTTPS engine origin or HTTP loopback origin without credentials, path or query.')
  const jobId = uuidv4(), clientId = uuidv4()
  const connection = new DinksterConnection({ id: asConnectionId(url.origin), baseUrl: url.origin,
    project, clientId, jobIdFactory: () => jobId, token: process.env.DINKSTER_ENGINE_TOKEN, fetchFn: workflowTransport })
  const scope = targets.length ? { kind: 'partial' as const, targets: targets.map(parseOccurrenceKey) } : { kind: 'full' as const }
  const result = await savedWorkflow(connection, JSON.parse(await readFile(file, 'utf8')), scope, basename(file), action, jobId)
  console.log(JSON.stringify({ engine: url.origin, project, clientId, action, ...result }))
  if (!result.ok) process.exitCode = 1
}

registerCatalog('en', english)
main(process.argv.slice(2)).catch(error => {
  const code = error instanceof RequestFailure ? error.code ?? `http.${error.status ?? 'unavailable'}` : 'workflow.failed'
  console.log(JSON.stringify({ ok: false, diagnostics: [{ code, message: String(error) }] }))
  process.exitCode = 1
})
