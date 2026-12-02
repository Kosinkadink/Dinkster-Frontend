import { sectionMembers, type BoardCardItem, type BoardDocument } from '@dinkster/core'

/** Dependencies refer to the producing run, not the current position of its pictures. */
export function boardSectionCards(board: BoardDocument, sectionId: string) {
  const cards = sectionMembers(board, sectionId).flatMap((id) => {
    const item = board.items[id]!
    return item.kind === 'workflow' || item.kind === 'blueprint' ? [item] : []
  })
  const dependencies = new Map<string, readonly string[]>()
  for (const card of cards) {
    const producers = new Set((card.continuedFrom ?? []).flatMap(({ itemId }) => {
      const producer = Object.values(board.runs ?? {}).find((run) => run.items.includes(itemId))?.card
      return producer && cards.some((candidate) => candidate.id === producer) ? [producer] : []
    }))
    dependencies.set(card.id, [...producers])
  }
  const ordered: BoardCardItem[] = []
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (card: BoardCardItem) => {
    if (visited.has(card.id)) return
    if (visiting.has(card.id)) throw new Error('The section has a circular card connection.')
    visiting.add(card.id)
    for (const id of dependencies.get(card.id) ?? []) {
      const parent = cards.find((candidate) => candidate.id === id)!
      visit(parent)
    }
    visiting.delete(card.id)
    visited.add(card.id)
    ordered.push(card)
  }
  cards.forEach(visit)
  return { cards: ordered, dependencies }
}
