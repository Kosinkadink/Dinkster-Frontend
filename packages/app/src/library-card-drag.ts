export const LIBRARY_CARD_DRAG_TYPE = 'application/x-dinkster-library-card+json'

export interface LibraryCardDrag {
  readonly project: string
  readonly owner: string
  readonly kind: 'workflow' | 'blueprint'
  readonly recordId: string
  readonly name: string
}

/** Transfers can come from another window and must not be trusted as records. */
export function readLibraryCardDrag(text: string): LibraryCardDrag {
  if (text.length > 16_384) throw new Error('Card drop is too large')
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid card drop')
  const data = value as Record<string, unknown>
  if (typeof data['project'] !== 'string' || typeof data['owner'] !== 'string' ||
      (data['kind'] !== 'workflow' && data['kind'] !== 'blueprint') ||
      typeof data['recordId'] !== 'string' || !data['recordId'] || typeof data['name'] !== 'string')
    throw new Error('Invalid card drop')
  return { project: data['project'], owner: data['owner'], kind: data['kind'], recordId: data['recordId'], name: data['name'] }
}
