import { describe, expect, it } from 'vitest'
import { autoSpecialization } from '../src/dynamic-slot.js'

const image = { kind: 'concrete', name: 'IMAGE' } as const
const variants = [
  { key: 'image', type: image },
  { key: 'latent', type: { kind: 'concrete', name: 'LATENT' } as const },
]

describe('DynamicSlot gesture-time auto specialization', () => {
  it('picks the only compatible variant', () => expect(autoSpecialization(image, variants, undefined)).toBe('image'))
  it('picks a whole image list without selecting an unresolved list', () => {
    const list = { kind: 'list', element: image } as const
    const choices = [{ key: 'one', type: image }, { key: 'many', type: list }]
    expect(autoSpecialization(list, choices, undefined)).toBe('many')
    expect(autoSpecialization({ kind: 'list', element: { kind: 'wildcard' } }, choices, undefined)).toBeUndefined()
    expect(autoSpecialization({ kind: 'list', element: { kind: 'variable', templateId: 'T' } }, choices, undefined)).toBeUndefined()
  })
  it('abstains for a union producer', () => expect(autoSpecialization({ kind: 'union', names: ['IMAGE', 'LATENT'] }, variants, undefined)).toBeUndefined())
  it('abstains for a wildcard producer', () => expect(autoSpecialization({ kind: 'wildcard' }, variants, undefined)).toBeUndefined())
  it('abstains when two variants accept the atom', () => expect(autoSpecialization(image, [...variants, { key: 'any', type: { kind: 'wildcard' } }], undefined)).toBeUndefined())
  it('flips a previous choice but leaves the matching kind alone', () => {
    expect(autoSpecialization(image, variants, 'latent')).toBe('image')
    expect(autoSpecialization(image, variants, 'image')).toBeUndefined()
  })
})
