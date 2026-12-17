// Engine requests go through callRoute in packages/client/src/http-endpoint.ts,
// which only accepts routes from the engine's route catalog. This check counts
// the engine path literals (string and template text naming /api/, /memory/,
// /cache/, /supervisor/, /packs/, /v1/, or /assets) that raw request sites
// still spell by hand. The allowlist records them per file; a count may only
// go down, and no file may be added.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const allowlistPath = resolve(
  repository,
  'scripts/engine-request-allowlist.json',
)
const write = process.argv.includes('--write')
const generatedFile = 'packages/client/src/http-routes.generated.ts'
const enginePath =
  /\/(?:api|memory|cache|supervisor|packs|v1)(?:[/?]|$)|\/assets(?:[/?]|$)/u

const NON_ENGINE_PATHS = {
  frontendBuildAsset: {
    file: 'packages/app/src/shell-route.ts',
    operation: 'checkBuildAsset404',
    literal: '/assets/',
    reason: 'Checks missing frontend build chunks on the page origin',
  },
  registryPackSchemas: {
    file: 'packages/client/src/dinkster-connection.ts',
    operation: 'DinksterConnection.fetchComfyTranslations.interfaces',
    literal: '/packs/',
    reason: 'Reads immutable schemas from the external registry static index',
  },
  registryPackNames: {
    file: 'packages/client/src/template-catalog.ts',
    operation: 'RemoteTemplateCatalog.listPackNames',
    literal: '/v1/packs?',
    reason: 'Lists display names from the external registry API',
  },
  registryTemplateThumbnail: {
    file: 'packages/client/src/template-catalog.ts',
    operation: 'RemoteTemplateCatalog.thumbnailUrl',
    literal: '/index/packs/',
    reason: 'Builds an immutable thumbnail URL on the external registry',
  },
  registryTemplateBody: {
    file: 'packages/client/src/template-catalog.ts',
    operation: 'RemoteTemplateCatalog.fetchBody',
    literal: '/index/packs/',
    reason: 'Reads an immutable template from the external registry',
  },
  qaAdminRead: {
    file: 'packages/site/src/admin.tsx',
    operation: 'adminView.read',
    literal: '/admin/api/',
    reason: 'Reads QA service administration data on the site host',
  },
  qaAdminAccount: {
    file: 'packages/site/src/admin.tsx',
    operation: 'adminView.accountForm',
    literal: '/admin/api/accounts/',
    reason: 'Updates QA service account permissions on the site host',
  },
  qaAdminInvitation: {
    file: 'packages/site/src/admin.tsx',
    operation: 'adminView.invitationForm',
    literal: '/admin/api/invitations',
    reason: 'Creates QA service invitations on the site host',
  },
  qaAdminDeleteInvitation: {
    file: 'packages/site/src/admin.tsx',
    operation: 'adminView',
    literal: '/admin/api/invitations/',
    reason: 'Deletes QA service invitations on the site host',
  },
  qaAdminSettings: {
    file: 'packages/site/src/admin.tsx',
    operation: 'adminView',
    literal: '/admin/api/settings',
    reason: 'Updates QA service limits on the site host',
  },
}
const exceptionCounts = new Map(
  Object.keys(NON_ENGINE_PATHS).map((name) => [name, 0]),
)

function operationOf(node) {
  const names = []
  for (let part = node.parent; part; part = part.parent) {
    if (
      (ts.isMethodDeclaration(part) ||
        ts.isFunctionDeclaration(part) ||
        ts.isClassDeclaration(part)) &&
      part.name
    )
      names.unshift(part.name.getText())
    else if (
      (ts.isArrowFunction(part) || ts.isFunctionExpression(part)) &&
      ts.isVariableDeclaration(part.parent) &&
      ts.isIdentifier(part.parent.name)
    )
      names.unshift(part.parent.name.text)
  }
  return names.join('.')
}

function nonEnginePath(file, node) {
  const operation = operationOf(node)
  for (const [name, exception] of Object.entries(NON_ENGINE_PATHS)) {
    if (
      exception.file === file &&
      exception.operation === operation &&
      exception.literal === node.text
    ) {
      exceptionCounts.set(name, exceptionCounts.get(name) + 1)
      return true
    }
  }
  return false
}

async function files(directory) {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) found.push(...(await files(path)))
    else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name))
      found.push(path)
  }
  return found
}

function isEnginePath(node) {
  return (
    (ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
    enginePath.test(node.text)
  )
}

const sources = []
for (const entry of await readdir(resolve(repository, 'packages'), {
  withFileTypes: true,
})) {
  if (!entry.isDirectory() || entry.name === 'e2e') continue
  try {
    sources.push(
      ...(await files(resolve(repository, 'packages', entry.name, 'src'))),
    )
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const counts = new Map()
for (const path of sources) {
  const rel = relative(repository, path).replaceAll('\\', '/')
  if (rel === generatedFile) continue
  const source = ts.createSourceFile(
    path,
    await readFile(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  let count = 0
  const visit = (node) => {
    if (isEnginePath(node) && !nonEnginePath(rel, node)) count += 1
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (count > 0) counts.set(rel, count)
}

const sorted = Object.fromEntries(
  [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)),
)
const allowed = JSON.parse(await readFile(allowlistPath, 'utf8'))
let failures = 0
for (const [name, count] of exceptionCounts) {
  if (count !== 1) {
    const exception = NON_ENGINE_PATHS[name]
    console.error(
      `${name}: expected one non-engine path in ${exception.file}:${exception.operation}, found ${count}. ${exception.reason}.`,
    )
    failures += 1
  }
}
for (const [path, count] of counts) {
  const ceiling = allowed[path] ?? 0
  if (count > ceiling) {
    console.error(
      `${path}: ${count} hand-written engine paths (allowed ${ceiling}). Call a declared route with callRoute from packages/client/src/http-endpoint.ts; declare a missing route in the engine first.`,
    )
    failures += 1
  }
}
if (failures > 0) process.exit(1)
if (write) {
  await writeFile(allowlistPath, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`engine requests: wrote ${counts.size} files`)
} else {
  for (const [path, ceiling] of Object.entries(allowed)) {
    const count = counts.get(path) ?? 0
    if (count < ceiling) {
      console.error(
        `${path}: allowlist says ${ceiling}, found ${count}. Run pnpm check:engine-requests:write to lower it.`,
      )
      failures += 1
    }
  }
  if (failures > 0) process.exit(1)
  console.log(
    `engine requests: ${[...counts.values()].reduce((a, b) => a + b, 0)} hand-written engine paths remain in ${counts.size} files`,
  )
}
