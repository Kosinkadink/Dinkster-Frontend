import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index < 0 ? fallback : args[index + 1]
}

const sourceRoot = resolve(option('--source', 'packages/app/src'))
const allowlistPath = resolve(
  option('--allowlist', 'scripts/ui-string-allowlist.json'),
)
const write = args.includes('--write')

async function sourceFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)))
    else if (
      entry.isFile() &&
      (entry.name.endsWith('.tsx') || entry.name === 'tooltips.ts')
    )
      files.push(path)
  }
  return files
}

function normalized(value) {
  return value.replace(/\s+/gu, ' ').trim()
}

function literals(sourceText, canvasHover = false) {
  const found = []
  const source = ts.createSourceFile(
    'screen.tsx',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const attributes = new Set([
    'title',
    'aria-label',
    'placeholder',
    'label',
    'alt',
    'data-tooltip-label',
    'data-tooltip-detail',
  ])
  const visit = (node) => {
    if (
      canvasHover &&
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node))
    ) {
      const parent = node.parent
      const technical =
        ts.isImportDeclaration(parent) ||
        ts.isExportDeclaration(parent) ||
        ts.isLiteralTypeNode(parent) ||
        /^(?:canvas\.|widgetSummary\.|saveTargetWidget\.|nodeHelp\.)[\w.]*$/u.test(
          node.text,
        ) ||
        (ts.isBinaryExpression(parent) &&
          [
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
          ].includes(parent.operatorToken.kind))
      // Single-token discriminants and field ids are protocol data, not prose.
      const identifiers = new Set([
        'min',
        'max',
        'step',
        'fixed',
        'increment',
        'decrement',
        'randomize',
        'zip',
        'input',
        'output',
        'skip',
        'omit',
        'accept',
        'fail',
        'stale',
        'expected',
        'core.saveTarget',
        'suffix',
      ])
      if (
        !technical &&
        /[A-Za-z]/u.test(node.text) &&
        !identifiers.has(node.text)
      )
        found.push(`hover:${node.text}`)
    }
    if (ts.isJsxText(node)) {
      const value = normalized(node.text)
      if (/[A-Za-z]/u.test(value)) found.push(`text:${value}`)
    } else if (
      ts.isJsxAttribute(node) &&
      attributes.has(node.name.text) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    ) {
      const value = normalized(node.initializer.text)
      if (/[A-Za-z]/u.test(value))
        found.push(`attribute:${node.name.text}:${value}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found.sort()
}

const snapshot = {}
for (const file of (await sourceFiles(sourceRoot)).sort()) {
  const found = literals(
    await readFile(file, 'utf8'),
    file.endsWith('/tooltips.ts'),
  )
  if (found.length > 0)
    snapshot[relative(sourceRoot, file).replaceAll('\\', '/')] = found
}

if (write) {
  await mkdir(dirname(allowlistPath), { recursive: true })
  await writeFile(allowlistPath, `${JSON.stringify(snapshot, null, 2)}\n`)
  process.exit(0)
}

let allowlist
try {
  allowlist = JSON.parse(await readFile(allowlistPath, 'utf8'))
} catch (error) {
  console.error(
    `Cannot read UI string allowlist: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}

const unlisted = Object.entries(snapshot).flatMap(([path, current]) => {
  const remaining = [...(allowlist[path] ?? [])]
  return current.flatMap((literal) => {
    const index = remaining.indexOf(literal)
    if (index < 0) return [`  ${path}: ${literal}`]
    remaining.splice(index, 1)
    return []
  })
})
if (unlisted.length > 0) {
  console.error(
    'New hardcoded UI strings are not in scripts/ui-string-allowlist.json:',
  )
  for (const literal of unlisted) console.error(literal)
  console.error(
    'Migrate new literals to catalog keys or refresh the intentional baseline with pnpm check:ui-strings:write.',
  )
  process.exit(1)
}
