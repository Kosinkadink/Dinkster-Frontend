import ts from 'typescript'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const threshold = 10
const exceptionsPath = 'scripts/duplicate-code-exceptions.json'

// Statements, object/type members and JSX attributes delimit logical lines.
// Punctuation-only fragments join the next line; formatting never adds lines.
// TypeScript's syntax tokens preserve names, operators and literal spelling,
// including regexes and templates, while excluding comments and imports.
function sourceLines(path) {
  const text = readFileSync(path, 'utf8')
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const boundaries = new Set()
  const tokens = []
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node))
      return
    if (
      ts.isStatement(node) ||
      ts.isPropertySignature(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isJsxAttribute(node) ||
      ts.isJsxSpreadAttribute(node)
    ) {
      boundaries.add(node.getStart(source))
      boundaries.add(node.end)
    }
    const children = node.getChildren(source)
    if (children.length) children.forEach(visit)
    else if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
      tokens.push({
        start: node.getStart(source),
        end: node.end,
        text: node.getText(source),
      })
    }
  }
  visit(source)
  const lines = []
  let current = []
  const flush = () => {
    if (current.some((token) => /[\w'"`]/u.test(token.text))) {
      lines.push({
        line: source.getLineAndCharacterOfPosition(current[0].start).line + 1,
        value: JSON.stringify(current.map((token) => token.text)),
      })
      current = []
    }
  }
  for (const token of tokens) {
    if (boundaries.has(token.start)) flush()
    current.push(token)
    if (boundaries.has(token.end)) flush()
  }
  flush()
  if (current.length && lines.length) {
    const last = lines.at(-1)
    last.value = JSON.stringify([
      ...JSON.parse(last.value),
      ...current.map((token) => token.text),
    ])
  }
  return lines
}

function collect(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory())
      return /^(?:gallery|test|tests|__tests__|e2e)$/.test(entry.name)
        ? []
        : collect(path)
    return /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
      ? [path]
      : []
  })
}

const files = new Map()
for (const entry of readdirSync(resolve(root, 'packages'), {
  withFileTypes: true,
})) {
  if (!entry.isDirectory()) continue
  for (const path of collect(
    resolve(root, 'packages', entry.name, 'src'),
  ).sort()) {
    files.set(relative(root, path).replaceAll('\\', '/'), sourceLines(path))
  }
}
const windows = new Map()
const matches = []
for (const [path, lines] of [...files].sort()) {
  for (let start = 0; start <= lines.length - threshold; start++) {
    const window = JSON.stringify(
      lines.slice(start, start + threshold).map((line) => line.value),
    )
    const previous = windows.get(window) ?? []
    for (const [other, offset] of previous) {
      if (other === path) continue
      const otherLines = files.get(other)
      if (
        start &&
        offset &&
        lines[start - 1].value === otherLines[offset - 1].value
      )
        continue
      let length = threshold
      while (
        start + length < lines.length &&
        offset + length < otherLines.length &&
        lines[start + length].value === otherLines[offset + length].value
      )
        length++
      matches.push({
        files: [other, path],
        starts: [otherLines[offset].line, lines[start].line],
        lines: length,
        sha256: createHash('sha256')
          .update(
            lines
              .slice(start, start + length)
              .map((line) => line.value)
              .join('\n'),
          )
          .digest('hex'),
      })
    }
    previous.push([path, start])
    windows.set(window, previous)
  }
}
const allowed = existsSync(resolve(root, exceptionsPath))
  ? JSON.parse(readFileSync(resolve(root, exceptionsPath), 'utf8'))
  : []
const key = (item) => JSON.stringify([item.files, item.sha256])
const limits = new Map(allowed.map((item) => [key(item), item.count]))
const counts = new Map()
for (const match of matches)
  counts.set(key(match), (counts.get(key(match)) ?? 0) + 1)
let failed = false
const base = process.env.DINKSTER_DUPLICATE_BASE_REF
const existsAtBase = (path) =>
  execFileSync('git', ['ls-tree', base, '--', path], {
    cwd: root,
    encoding: 'utf8',
  }).trim() !== ''
if (
  base &&
  (existsAtBase(exceptionsPath) ||
    existsAtBase('scripts/check-duplicate-code.mjs'))
) {
  const baseline = existsAtBase(exceptionsPath)
    ? JSON.parse(
        execFileSync('git', ['show', `${base}:${exceptionsPath}`], {
          cwd: root,
          encoding: 'utf8',
        }),
      )
    : []
  const previous = new Map(baseline.map((item) => [key(item), item.count]))
  for (const item of allowed) {
    if (item.count > (previous.get(key(item)) ?? 0)) {
      console.error(`Exception list may only shrink: ${key(item)}`)
      failed = true
    }
  }
}
for (const item of allowed) {
  if (!item.reason || (counts.get(key(item)) ?? 0) < item.count) {
    console.error(
      `Remove stale or unexplained duplicate exception: ${key(item)}`,
    )
    failed = true
  }
}
const unrecorded = matches.filter(
  (match) => (counts.get(key(match)) ?? 0) > (limits.get(key(match)) ?? 0),
)
for (const match of process.argv.includes('--json') ? matches : unrecorded)
  console.log(JSON.stringify(match))
console.log(
  `Duplicate blocks: ${matches.length}; unrecorded: ${unrecorded.length}; duplicated significant lines: ${matches.reduce((sum, match) => sum + match.lines, 0)}`,
)
process.exitCode = Number(failed || unrecorded.length > 0)
