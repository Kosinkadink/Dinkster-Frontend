const { readFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { hash } = require('node:crypto')
const { compileFunction } = require('node:vm')

// The launcher supplies the installed wheel's RECORD digest, never a script path.
const [digest] = process.argv.splice(2, 1)
const filename = join(
  dirname(process.execPath),
  '..',
  'dinkster_workflow',
  'workflow.cjs',
)
try {
  const source = readFileSync(filename)
  if (hash('sha256', source, 'base64url') !== digest)
    throw new Error('Invalid payload')
  // SEA require only exposes built-ins. Execute exactly the bytes just checked.
  compileFunction(source.toString('utf8'), ['require'], { filename })(require)
} catch {
  console.log(
    JSON.stringify({
      ok: false,
      diagnostics: [
        {
          code: 'workflow.runtimeUnavailable',
          message: 'Reinstall the workflow compiler and runtime.',
        },
      ],
    }),
  )
  process.exitCode = 1
}
