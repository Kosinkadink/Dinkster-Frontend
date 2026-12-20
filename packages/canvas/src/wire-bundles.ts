import type { SceneLink } from './scene.js'
import { canvasPaintTokens } from './tokens.js'

/** Parallel outlet lanes retain their identity while endpoints move. */
export class WireBundles {
  private topology = ''
  private readonly offsets = new Map<string, number>()

  get lanes(): ReadonlyMap<string, number> {
    return this.offsets
  }

  update(links: readonly SceneLink[], graphId = ''): void {
    const topology = JSON.stringify([graphId, links.map((link) => [link.id, link.from, link.to, link.hidden, link.foldedEndpoint, link.netId]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))])
    if (topology === this.topology) return
    this.topology = topology
    this.offsets.clear()
    const t = canvasPaintTokens.link.bundle
    const outlets = new Map<string, SceneLink[]>()
    for (const link of links) {
      if (link.hidden || link.foldedEndpoint || link.netId !== undefined) continue
      const key = JSON.stringify(link.from)
      const group = outlets.get(key) ?? []
      group.push(link)
      outlets.set(key, group)
    }
    for (const group of outlets.values()) {
      const candidates = group.filter((link) => link.x2 - link.x1 >= t.minGap)
      if (candidates.length < 2) continue
      candidates.sort((a, b) => a.id.localeCompare(b.id))
      for (const [rank, link] of candidates.entries()) {
        const offset = t.outletExit + rank * t.laneGap
        // Leave a socket exit at both ends; narrow gutters stay unbundled.
        if (offset + t.inletReserve < link.x2 - link.x1) this.offsets.set(link.id, offset)
      }
    }
  }

  bendX(linkId: string, sourceX: number): number | undefined {
    const offset = this.offsets.get(linkId)
    return offset === undefined ? undefined : sourceX + offset
  }
}
