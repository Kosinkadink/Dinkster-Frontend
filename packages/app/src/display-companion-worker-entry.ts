import { displayCompanionSources, type DisplayCompanionInput } from './display-companion-sources.js'

self.onmessage = ({ data }: MessageEvent<{ id: number; input: DisplayCompanionInput }>) => {
  try {
    self.postMessage({ id: data.id, sources: displayCompanionSources(data.input) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
