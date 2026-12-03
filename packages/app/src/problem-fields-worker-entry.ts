import { problemFields, type ProblemFieldsInput } from './problem-fields.js'

self.onmessage = ({ data }: MessageEvent<{ id: number; input: ProblemFieldsInput }>) => {
  try {
    self.postMessage({ id: data.id, result: problemFields(data.input) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
