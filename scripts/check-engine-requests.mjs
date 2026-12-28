// Engine requests go through callRoute in packages/client/src/http-endpoint.ts,
// which only accepts routes from the engine's route catalog. This check counts
// engine path literals (string and template text naming /api/, /memory/,
// /cache/, /supervisor/, /packs/, /v1/, or /assets). Only the narrowly named
// protocol identities and non-engine services below may spell a path by hand.
import { readdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const generatedFile = 'packages/client/src/http-routes.generated.ts'
const enginePath =
  /\/(?:api|memory|cache|supervisor|packs|v1)(?:[/?]|$)|\/assets(?:[/?]|$)/u

const PATH_IDENTITIES = {
  packReconnectTarget: {
    file: 'packages/client/src/routes/packs.ts',
    operation: 'PacksRoutes.reconnectTarget',
    literal: '/api/packs/install/targets/',
    reason:
      'Validates a preparation-bound target prefix returned by the engine; never constructs a request path',
  },
  extensionSnapshotModule: {
    file: 'packages/core/src/extensions/manifest.ts',
    operation: 'frontendRows',
    literal: '/api/extension-assets/',
    reason:
      'Core validates immutable module identity in a snapshot without importing the client transport',
  },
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
  Object.keys(PATH_IDENTITIES).map((name) => [name, 0]),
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
  for (const [name, exception] of Object.entries(PATH_IDENTITIES)) {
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
const program = ts.createProgram(sources, {
  jsx: ts.JsxEmit.Preserve,
  jsxImportSource: 'solid-js',
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
})
const checker = program.getTypeChecker()
const assetRoutes = program
  .getSourceFile(resolve(repository, 'packages/client/src/routes/assets.ts'))
  .statements.find(
    (node) => ts.isClassDeclaration(node) && node.name?.text === 'AssetsRoutes',
  )
const routeMethods = new Set(
  assetRoutes.members
    .filter(ts.isMethodDeclaration)
    .map((method) => method.name.text),
)
const assetReads = new Set([
  'AssetsRoutes',
  'requestAssetUrl',
  'ENGINE_ROUTES',
  'callRoute',
  'routeUrl',
  'assetUrl',
  'assetPreviewUrl',
  'assetTransport',
  'fetchAssetBytes',
  'fetchAssetBlob',
  'assetLifetime',
])

function memberName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) || ts.isComputedPropertyName(node)) {
    const key = ts.isElementAccessExpression(node)
      ? node.argumentExpression
      : node.expression
    return ts.isStringLiteralLike(key)
      ? key.text
      : checker.getTypeAtLocation(key).value
  }
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
    return memberName(node.name)
  if (ts.isBindingElement(node) || ts.isImportSpecifier(node))
    return memberName(node.propertyName ?? node.name)
}

function protectedAssetRead(node) {
  if (ts.isNewExpression(node))
    return (
      checker.getTypeAtLocation(node).getSymbol()?.valueDeclaration ===
      assetRoutes
    )
  const assignment =
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    ts.isBinaryExpression(node.parent.parent) &&
    node.parent.parent.left === node.parent
  if (
    !assignment &&
    !ts.isPropertyAccessExpression(node) &&
    !ts.isElementAccessExpression(node) &&
    !ts.isBindingElement(node) &&
    !ts.isImportSpecifier(node)
  )
    return false
  const name = memberName(node)
  if (assetReads.has(name)) return true
  if (name !== 'assets' && !routeMethods.has(name)) return false
  // The route object exposes unchecked response bodies, including when a
  // caller extracts the entire area before choosing a rendition.
  const owner = assignment
    ? node.parent.parent.right
    : ts.isBindingElement(node)
      ? (node.parent.parent.initializer ?? node.parent.parent)
      : node.expression
  if (name === 'assets' && owner && memberName(owner) === 'api') return true
  // Follow typed aliases and parameters, including Pick<AssetsRoutes, ...>.
  if (
    owner &&
    checker
      .getTypeAtLocation(owner)
      .getProperty(name)
      ?.declarations?.some((decl) => decl.parent === assetRoutes)
  )
    return true
  return (
    name === 'assets' &&
    checker.getTypeAtLocation(node).getSymbol()?.valueDeclaration ===
      assetRoutes
  )
}

let failures = 0
for (const path of sources) {
  const rel = relative(repository, path).replaceAll('\\', '/')
  if (rel === generatedFile) continue
  const source = program.getSourceFile(path)
  let count = 0
  const visit = (node) => {
    if (
      !rel.startsWith('packages/client/') &&
      rel !== 'packages/app/src/asset-content.ts' &&
      protectedAssetRead(node)
    ) {
      console.error(
        `${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: use assetView or useAsset for protected media`,
      )
      failures++
    }
    if (isEnginePath(node) && !nonEnginePath(rel, node)) count += 1
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (count > 0) counts.set(rel, count)
}

for (const [name, count] of exceptionCounts) {
  if (count !== 1) {
    const exception = PATH_IDENTITIES[name]
    console.error(
      `${name}: expected one protocol or external path in ${exception.file}:${exception.operation}, found ${count}. ${exception.reason}.`,
    )
    failures += 1
  }
}
for (const [path, count] of counts) {
  console.error(
    `${path}: ${count} hand-written engine paths. Call a declared route with callRoute from packages/client/src/http-endpoint.ts; declare a missing route in the engine first.`,
  )
  failures += 1
}
if (failures > 0) process.exit(1)
console.log('engine requests: no hand-written engine paths')
