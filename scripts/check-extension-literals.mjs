import { access, readFile, readdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

export async function checkExtensionLiterals(
  args,
  { cwd = process.cwd() } = {},
) {
  const hasSource = args.includes('--source')
  const repositoryRoot = resolve(
    cwd,
    hasSource ? args[args.indexOf('--source') + 1] : '.',
  )
  const defaultRoots = []
  if (!hasSource) {
    for (const entry of await readdir(resolve(repositoryRoot, 'packages'), {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) continue
      const source = resolve(repositoryRoot, 'packages', entry.name, 'src')
      try {
        await access(source)
        defaultRoots.push(source)
      } catch {}
    }
  }
  const sourceRoots = hasSource ? [repositoryRoot] : defaultRoots
  const nodeIdPattern = /^dinkster(?:\.[a-z0-9_-]+){2,}$/u
  const nonNodeIds = new Map([
    [
      'packages/app/src/LibraryPanel.tsx',
      new Set(['dinkster.library.view.v1']),
    ],
    [
      'packages/core/src/events/dinkster.ts',
      new Set([
        'dinkster.compositor.state',
        'dinkster.curve.histogram',
        'dinkster.glsl.state',
      ]),
    ],
  ])
  const equalityOperators = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ])

  async function sourceFiles(directory) {
    const found = []
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name)
      const normalized = path.replaceAll('\\', '/')
      if (entry.isDirectory() && entry.name !== 'extensions')
        found.push(...(await sourceFiles(path)))
      else if (
        entry.isFile() &&
        /\.(?:ts|tsx)$/u.test(entry.name) &&
        !normalized.includes('/extensions/')
      )
        found.push(path)
    }
    return found
  }

  function literalValue(node) {
    return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
      ? node.text
      : undefined
  }

  function location(source, node) {
    const point = source.getLineAndCharacterOfPosition(node.getStart(source))
    return { line: point.line + 1, column: point.character + 1 }
  }

  function scan(path, sourceText) {
    const source = ts.createSourceFile(
      path,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
    )
    const normalizedPath = relative(repositoryRoot, path).replaceAll('\\', '/')
    const sites = []
    const visit = (node) => {
      const value = literalValue(node)
      if (
        value !== undefined &&
        nodeIdPattern.test(value) &&
        !nonNodeIds.get(normalizedPath)?.has(value)
      ) {
        sites.push({
          kind: 'nodeIdLiteral',
          path: normalizedPath,
          ...location(source, node),
          symbol: value,
        })
      }
      if (
        ts.isBinaryExpression(node) &&
        equalityOperators.has(node.operatorToken.kind)
      ) {
        const left = literalValue(node.left)
        const right = literalValue(node.right)
        const value = left ?? right
        const expression = left === undefined ? node.left : node.right
        if (
          value !== undefined &&
          /\bwidgetType\b/u.test(expression.getText(source))
        ) {
          sites.push({
            kind: 'widgetTypeComparison',
            path: normalizedPath,
            ...location(source, node),
            symbol: `widgetType:${value}`,
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return sites
  }

  const sites = []
  for (const root of sourceRoots) {
    for (const path of (await sourceFiles(root)).sort())
      sites.push(...scan(path, await readFile(path, 'utf8')))
  }
  if (sites.length > 0) {
    throw new Error(
      [
        'Host code names a node type or compares widgetType:',
        ...sites.map(
          (site) =>
            `  ${site.path}:${site.line}:${site.column} ${site.kind} ${site.symbol}`,
        ),
        "Ask the node's or widget's declaration what it can do instead.",
      ].join('\n'),
    )
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await checkExtensionLiterals(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
