import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import { buildDinksterRegistry } from '../packages/client/src/dinkster-connection.js'
import { createNodeSearch } from '../packages/core/src/node-search.js'
import { nodeSearchFields, rankSearch } from '../packages/core/src/search.js'
import { searchVisibilityOf } from '../packages/core/src/schema/model.js'

const path = process.argv[2]
if (path === undefined)
  throw new Error(
    'Usage: pnpm exec tsx scripts/bench-node-search.ts catalog.json',
  )
const raw = readFileSync(path)
const registry = buildDinksterRegistry('benchmark', JSON.parse(raw.toString()))
const nodes = [...registry.schemas.values()].filter(
  (node) => searchVisibilityOf(node) === 'normal',
)
const fields = (node: (typeof nodes)[number]) => [
  ...nodeSearchFields(node),
  ...(node.pack === undefined
    ? []
    : [
        {
          text: registry.packs?.get(node.pack)?.displayName ?? node.pack,
          weight: 1,
        },
      ]),
]
const begin = performance.now()
const search = createNodeSearch(nodes, fields, (node) => node.displayName)
const preparationMs = performance.now() - begin
const queries = [
  'load iamge',
  'ksmapler',
  'image load',
  'vae dec',
  'upscal',
  'load image',
  'load imge',
  'load immage',
  'load imafe',
  'lo im',
  'vae decode',
  'vae deocde',
  'decode vae',
  'sampl',
  'ksamplr',
  'save iamge',
  'image save',
  'load checkpiont',
  'clip text',
  'text clip',
  'latent empty',
  'image scale',
  'upscale model',
  'load lora',
  'banana qzxw',
]
const comparison = queries.map((query) => ({
  query,
  before: rankSearch(query, nodes, nodeSearchFields, {
    nameOf: (node) => node.displayName,
  })
    .slice(0, 3)
    .map((node) => node.displayName),
  after: search(query)
    .slice(0, 3)
    .map((node) => node.displayName),
}))
const strokes = [
  ...new Set(
    queries.flatMap((query) =>
      Array.from({ length: query.length }, (_, index) =>
        query.slice(0, index + 1),
      ),
    ),
  ),
]
const measurements = strokes.map((query) => {
  const samples = Array.from({ length: 30 }, () => {
    const start = performance.now()
    search(query)
    return performance.now() - start
  }).sort((a, b) => a - b)
  return {
    query,
    medianMs: samples[15],
    p95Ms: samples[28],
    maxMs: samples[29],
  }
})
console.log(
  JSON.stringify(
    {
      host: hostname(),
      node: process.version,
      catalogSha256: createHash('sha256').update(raw).digest('hex'),
      catalogNodes: registry.schemas.size,
      searchableNodes: nodes.length,
      preparationMs,
      comparison,
      measurements,
    },
    null,
    2,
  ),
)
