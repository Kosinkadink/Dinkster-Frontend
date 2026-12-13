/** Import the tracked GGUF acceptance workflow using the product's public path. */
import { readFileSync, writeFileSync } from 'node:fs'
import { compile } from '../packages/core/src/compile/compile.js'
import { importLitegraph, resolveImportedAssetLiterals } from '../packages/core/src/format/import-litegraph.js'
import type { JsonObject } from '../packages/core/src/format/document.js'
import { asConnectionId, asNodeId } from '../packages/core/src/ids.js'
import { parseDinksterNodes, type DinksterNodesPayload } from '../packages/core/src/schema/dinkster-wire.js'
import { promptToDinksterGraph } from '../packages/client/src/dinkster-connection.js'

const [catalogPath, workflowPath, bindingsPath, outputPath] = process.argv.slice(2)
if (!catalogPath || !workflowPath || !bindingsPath || !outputPath) {
  throw new Error('Usage: node --import tsx scripts/import-gguf-workflow.mts catalog.json workflow.json bindings.json output.json')
}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const catalog = parseDinksterNodes(read(catalogPath) as DinksterNodesPayload)
const resolve = (type: string) => catalog.schemas.get(type)
const translations = [...catalog.schemas.values()].flatMap((schema) =>
  (schema.replacements ?? []).map((rule) => ({ rule, schema, interfaces: [...catalog.schemas.values()] })))
const imported = importLitegraph(read(workflowPath) as JsonObject, resolve, undefined, translations, catalog.schemas.values())
if (!imported.document || [...catalog.diagnostics, ...imported.diagnostics].some((d) => d.severity === 'error')) {
  throw new Error(JSON.stringify({ catalog: catalog.diagnostics, imported: imported.diagnostics }))
}
const bindings = read(bindingsPath) as JsonObject
const bound = resolveImportedAssetLiterals(imported.document, resolve, (name) => bindings[name])
if (bound.unresolved.length) throw new Error(JSON.stringify(bound.unresolved))
const compiled = compile({ document: bound.document, revision: 0, resolve,
  scope: { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('n8') }] },
  connection: asConnectionId('gguf-acceptance'), schemaHash: 'gguf-acceptance',
  graphFeatures: ['typedLiteral'] })
if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
const native = promptToDinksterGraph(compiled.artifact.prompt, resolve)
if (!native.ok) throw new Error(JSON.stringify(native.diagnostics))
writeFileSync(outputPath, JSON.stringify({ source: read(workflowPath), document: bound.document,
  diagnostics: imported.diagnostics, prompt: compiled.artifact.prompt, graph: native.graph,
  targets: compiled.artifact.partialTargets }, null, 2) + '\n')
