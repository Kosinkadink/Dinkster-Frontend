import { setLocale } from '@dinkster/core'
import { render } from 'solid-js/web'
import { expect, it } from 'vitest'
import { BadgePopover } from '../src/BadgePopover.js'

it('describes subgraph contents without internal ids and uses the right node plural', () => {
  setLocale('en')
  for (const [count, description] of [[1, '1 node.'], [2, '2 nodes.']] as const) {
    const host = document.createElement('div')
    const dispose = render(() => <BadgePopover
      anchor={{ x: 0, y: 0, nodeId: 'use', badge: { id: 'core.subgraph', glyph: 'Subgraph', color: '' } }}
      subgraphInfo={() => ({ defId: 'internal-graph-id', name: 'Number tools', nodeCount: count })}
      problems={() => []}
      deprecationInfo={() => undefined}
      onOpenSubgraph={() => {}}
      onClose={() => {}}
    />, host)
    try {
      expect(host.textContent).toContain('Subgraph: Number tools')
      expect(host.textContent).toContain(`${description} Edits affect every use of this subgraph.`)
      expect(host.querySelector('[data-testid="badge-open-subgraph"]')?.textContent).toBe('Open subgraph')
      expect(host.textContent).not.toContain('internal-graph-id')
    } finally {
      dispose()
    }
  }
})
