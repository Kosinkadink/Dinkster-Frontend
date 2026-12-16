import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { FAILSAFE_SCHEMA, load } from 'js-yaml'

// Count literal sibling commits outside their single home. YAML mappings for
// unrelated checkouts and action references keep their own independent pins.
const home = '.github/ci-siblings.json'
const commit = /\b[0-9a-fA-F]{40}\b/g
const sibling =
  /(?<![\w-])(?:Dinkster|dinkster-nodes)(?![\w-])|\b(?:DINKSTER|ENGINE|(?:DEFAULT_)?PACKS|NODES)_(?:REF|COMMIT|SHA)\b/i
const { values } = parseArgs({
  options: {
    root: {
      type: 'string',
      default: fileURLToPath(new URL('../', import.meta.url)),
    },
  },
})
const root = resolve(values.root)
const pins = JSON.parse(readFileSync(resolve(root, home), 'utf8'))
if (
  Object.keys(pins).sort().join(',') !== 'DEFAULT_PACKS_REF,DINKSTER_REF' ||
  !Object.values(pins).every(
    (value) => typeof value === 'string' && /^[0-9a-fA-F]{40}$/.test(value),
  )
) {
  console.error(
    `${home}: require exactly DINKSTER_REF and DEFAULT_PACKS_REF as full commits`,
  )
  process.exit(1)
}

function yamlCommits(value) {
  if (typeof value === 'string') return value.match(commit) ?? []
  if (Array.isArray(value)) return value.flatMap(yamlCommits)
  if (!value || typeof value !== 'object') return []
  if (typeof value.repository === 'string' && !sibling.test(value.repository))
    return []
  return Object.entries(value).flatMap(([key, child]) =>
    key === 'uses' ? [] : [...yamlCommits(key), ...yamlCommits(child)],
  )
}

const tracked = execFileSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
}).split('\0')
let failures = 0
for (const name of tracked) {
  if (
    !name ||
    name === home ||
    (!name
      .split('/')
      .some((part) => ['.github', 'scripts', 'tools'].includes(part)) &&
      !/^[^/]+\.(?:py|sh|ps1|mjs|js)$/.test(name))
  )
    continue
  const text = readFileSync(resolve(root, name), 'utf8')
  if (!sibling.test(text)) continue
  const literals = /\.ya?ml$/.test(extname(name))
    ? new Set(yamlCommits(load(text, { schema: FAILSAFE_SCHEMA })))
    : null
  for (const [index, line] of text.split('\n').entries()) {
    if (
      !(line.match(commit) ?? []).some((sha) => !literals || literals.has(sha))
    )
      continue
    console.error(`${name}:${index + 1}: move sibling commit to ${home}`)
    failures++
  }
}
console.log(`Sibling pins outside ${home}: ${failures} (ceiling 0)`)
if (failures) process.exitCode = 1
