import { readFile, readdir } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

export async function checkRawControls(args) {
  const problems = []
  const option = (name, fallback) => {
    const index = args.indexOf(name)
    return index < 0 ? fallback : args[index + 1]
  }
  const root = resolve(option('--source', '.'))
  const controls = new Set(['button', 'input', 'select', 'textarea'])
  const primitiveFiles = new Set([
    'packages/app/src/ProductControls.tsx',
    'packages/app/src/ProductSelect.tsx',
  ])

  async function files(directory) {
    const found = []
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) found.push(...(await files(path)))
      else if (entry.isFile() && /\.(?:ts|tsx|css)$/u.test(entry.name))
        found.push(path)
    }
    return found
  }

  function countTs(path, sourceText) {
    const source = ts.createSourceFile(
      path,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    )
    let rawControl = 0
    let inlineStyle = 0
    const visit = (node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        controls.has(node.tagName.getText(source))
      ) {
        rawControl += 1
      }
      if (ts.isJsxAttribute(node) && node.name.text === 'style')
        inlineStyle += 1
      ts.forEachChild(node, visit)
    }
    visit(source)
    return { rawControl, inlineStyle }
  }

  function countCss(sourceText) {
    const declarations =
      sourceText.match(
        /(?:^|[;{])\s*(?:background(?:-color)?|color|border(?:-(?:top|right|bottom|left))?(?:-color)?|border-radius)\s*:\s*[^;}]+/gmu,
      ) ?? []
    return declarations.filter((declaration) =>
      /(?:#[\da-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(|border-radius\s*:\s*\d)/iu.test(
        declaration,
      ),
    ).length
  }

  const counts = []
  const sourceRoot = args.includes('--source')
    ? root
    : resolve(root, 'packages/app/src')
  const declaredTokens = new Set(
    (
      await readFile(
        new URL('../packages/core/src/ui/tokens.ts', import.meta.url),
        'utf8',
      )
    ).match(/--dinkster-[\w-]+(?=['"]:)/gu) ?? [],
  )
  const components = JSON.parse(
    await readFile(
      new URL('../branding/tokens/dinkster-components.json', import.meta.url),
      'utf8',
    ),
  )
  for (const key of Object.keys(components.layout))
    declaredTokens.add(
      `--dinkster-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    )
  const tokenReferences = []
  let cssLiterals = 0
  const sharedAppStyles = resolve(root, 'packages/ui/app-styles')
  const paths = await files(sourceRoot)
  if (!args.includes('--source')) paths.push(...(await files(sharedAppStyles)))
  for (const path of paths.sort()) {
    const relativePath = relative(root, path).replaceAll('\\', '/')
    const sourceText = await readFile(path, 'utf8')
    for (const match of sourceText.matchAll(/(--dinkster-[\w-]+)['"]?\s*:/gu))
      declaredTokens.add(match[1])
    for (const match of sourceText.matchAll(/var\(\s*(--dinkster-[\w-]+)/gu))
      tokenReferences.push({ name: match[1], path: relativePath })
    if (path.endsWith('.css')) {
      if (
        basename(path) === 'styles.css' ||
        relative(sourceRoot, path)
          .replaceAll('\\', '/')
          .startsWith('styles/') ||
        path === resolve(sharedAppStyles, 'app.css') ||
        relative(sharedAppStyles, path)
          .replaceAll('\\', '/')
          .startsWith('styles/')
      )
        cssLiterals += countCss(sourceText)
      continue
    }
    const result = countTs(path, sourceText)
    if (result.inlineStyle > 0)
      problems.push(
        `${relativePath}: JSX style= is forbidden; use productGeometry for runtime layout and animation or the shared stylesheet for fixed design values.`,
      )
    if (result.rawControl > 0 && !primitiveFiles.has(relativePath)) {
      counts.push({
        kind: 'rawControl',
        path: relativePath,
        count: result.rawControl,
      })
    }
  }
  if (cssLiterals > 0)
    counts.push({
      kind: 'cssLiteral',
      path: relative(root, resolve(sourceRoot, 'styles.css')).replaceAll(
        '\\',
        '/',
      ),
      count: cssLiterals,
    })

  const undefinedTokens = tokenReferences.filter(
    ({ name }) => !declaredTokens.has(name),
  )
  if (undefinedTokens.length > 0) {
    problems.push('Undefined design tokens:')
    for (const { name, path } of undefinedTokens)
      problems.push(`  ${path}: ${name}`)
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))

  if (counts.length > 0)
    throw new Error(
      [
        'Raw controls and CSS literals are forbidden; use Product controls and design tokens:',
        ...counts.map(
          (entry) => `  ${entry.kind} ${entry.path}: ${entry.count}`,
        ),
      ].join('\n'),
    )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await checkRawControls(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
