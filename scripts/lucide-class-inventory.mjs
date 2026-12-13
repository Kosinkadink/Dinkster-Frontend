import { readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const dependency = new URL(
  '../packages/ui/node_modules/lucide-solid/',
  import.meta.url,
)
const output = new URL('../packages/e2e/lucide-classes.json', import.meta.url)
const { version } = JSON.parse(
  await readFile(new URL('package.json', dependency), 'utf8'),
)
const { toKebabCase } = await import(
  new URL('dist/esm/shared/src/utils/toKebabCase.mjs', dependency)
)
const { toPascalCase } = await import(
  new URL('dist/esm/shared/src/utils/toPascalCase.mjs', dependency)
)
const icon = await readFile(new URL('dist/esm/Icon.mjs', dependency), 'utf8')
const base = /mergeClasses\('([^']+)', '([^']+)'/u.exec(icon)
if (!base)
  throw new Error(
    'Lucide class generation changed; inspect Icon.mjs before regenerating',
  )
const classes = new Set(base.slice(1))
const icons = new URL('dist/esm/icons/', dependency)
for (const filename of await readdir(icons)) {
  if (!filename.endsWith('.mjs') || filename === 'index.mjs') continue
  const source = await readFile(new URL(filename, icons), 'utf8')
  const name = /\bname: "([^"]+)"/u.exec(source)?.[1]
  if (!name) throw new Error(`Cannot read Lucide icon name: ${filename}`)
  classes.add(`lucide-${toKebabCase(toPascalCase(name))}`)
  classes.add(`lucide-${toKebabCase(name)}`)
}
const content = `${JSON.stringify({ version, classes: [...classes].sort() }, null, 2)}\n`
if (process.argv.includes('--write')) {
  await writeFile(output, content)
  console.log(`Generated ${classes.size} exact Lucide ${version} class names`)
} else if ((await readFile(output, 'utf8')) !== content) {
  throw new Error(
    `Lucide class inventory is stale; run node ${fileURLToPath(new URL('./lucide-class-inventory.mjs', import.meta.url))} --write`,
  )
}
