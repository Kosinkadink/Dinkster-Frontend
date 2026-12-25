import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

const known = JSON.parse(
  readFileSync(new URL('../.github/known-failures.json', import.meta.url)),
)
const entries = new Map()
for (const { project, file, title, signature, issue } of known) {
  const key = JSON.stringify([project, file, title, signature])
  if (
    ![project, file, title].every((s) => typeof s === 'string' && s.trim()) ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !Number.isSafeInteger(issue) ||
    issue < 1 ||
    entries.has(key)
  )
    throw new Error(`Invalid or duplicate Full failure: ${key}`)
  entries.set(key, issue)
}

function* specs(suites) {
  for (const suite of suites) {
    yield* suite.specs
    yield* specs(suite.suites ?? [])
  }
}

for (const path of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(path))
  const failures = []
  for (const spec of specs(report.suites)) {
    for (const test of spec.tests) {
      if (test.status !== 'unexpected') continue
      const { projectName: project } = test
      const { file, title } = spec
      // Include every retry and diagnostic. A different assertion in a known
      // test must be investigated separately, even at the same line number.
      const signature = createHash('sha256')
        .update(
          JSON.stringify([
            spec.id,
            test.results.map((result) => [
              result.status,
              result.errors.map((error) =>
                stripVTControlCharacters(error.message),
              ),
            ]),
          ]),
        )
        .digest('hex')
      const issue = entries.get(
        JSON.stringify([project, file, title, signature]),
      )
      failures.push({ project, file, title, signature, issue })
    }
  }
  if (report.errors.length || failures.length !== report.stats.unexpected)
    throw new Error(`Unattributed browser failure in ${path}`)
  const unlisted = failures.filter((f) => !f.issue).length
  const summary = `Full: ${failures.length - unlisted} known, ${unlisted} unlisted in ${path}`
  console.log(summary, JSON.stringify(failures, null, 2))
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n`)
  if (unlisted) process.exitCode = 1
}
