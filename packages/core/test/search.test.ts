/**
 * Shared search scorer tests. The contract: one deterministic ranking for
 * every search box - AND token semantics, exact > prefix > word-boundary >
 * substring quality tiers scaled by field weight, typo tolerance only for
 * 4+ character tokens, ties keeping the caller's pre-sorted order, and NO
 * fzf-style letter-scatter subsequence matches.
 */
import { describe, expect, it } from 'vitest'
import { nodeSearchFields, rankSearch, scoreMatch, type SearchField } from '../src/search.js'
import { createNodeSearch } from '../src/node-search.js'

const f = (text: string, weight = 1): SearchField => ({ text, weight })

describe('scoreMatch quality tiers', () => {

  it('exact > prefix > word-boundary > substring on the same field', () => {
    const exact = scoreMatch('ksampler', [f('ksampler')])!
    const prefix = scoreMatch('ksamp', [f('ksampler')])!
    const wordPrefix = scoreMatch('samp', [f('advanced sampler')])!
    const substring = scoreMatch('ampl', [f('ksampler')])!
    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(wordPrefix)
    expect(wordPrefix).toBeGreaterThan(substring)
  })

  it('field weight scales the score: a name hit beats a category hit', () => {
    const inName = scoreMatch('load', [f('Load Video', 3), f('video', 1)])!
    const inCategory = scoreMatch('video', [f('Load Checkpoint', 3), f('video', 1)])!
    expect(inName).toBeGreaterThan(inCategory)
  })

  it('word boundaries split on non-alphanumerics (dots, dashes, underscores)', () => {
    expect(scoreMatch('add', [f('std.math.add_ints')])).toBeGreaterThan(scoreMatch('dd', [f('std.math.add_ints')])!)
    expect(scoreMatch('ints', [f('std.math.add_ints')])).toBeDefined()
  })

  it('NO subsequence matching: scattered letters do not match', () => {
    // 'kslr' is a subsequence of 'ksampler' but not a substring/typo.
    expect(scoreMatch('kslr', [f('ksampler')])).toBeUndefined()
  })

  it('AND semantics: every token must match some field', () => {
    const fields = [f('Load Video'), f('vhs.load')]
    expect(scoreMatch('load video', fields)).toBeDefined()
    expect(scoreMatch('load audio', fields)).toBeUndefined()
  })

})

describe('typo tolerance', () => {
  it('one edit matches for 4+ character tokens; two edits do not', () => {
    expect(scoreMatch('samplor', [f('advanced sampler')])).toBeDefined() // 1 substitution
    expect(scoreMatch('videp', [f('Load Video')])).toBeDefined() // 1 substitution
    expect(scoreMatch('sampelr', [f('advanced sampler')])).toBeUndefined() // transposition = 2 edits
  })

  it('short tokens never fuzz', () => {
    expect(scoreMatch('vhx', [f('vhs.load')])).toBeUndefined() // 3 chars, 1 edit away from 'vhs'
  })

  it('typo hits rank below any true match', () => {
    const typo = scoreMatch('samplor', [f('sampler')])!
    const substring = scoreMatch('ampl', [f('sampler')])!
    expect(substring).toBeGreaterThan(typo)
  })
})

describe('rankSearch', () => {
  interface Item {
    readonly name: string
    readonly type: string
    readonly category: string
  }
  const items: Item[] = [
    { name: 'Empty Latent Image', type: 'EmptyLatentImage', category: 'latent' },
    { name: 'KSampler', type: 'KSampler', category: 'sampling' },
    { name: 'KSampler (Advanced)', type: 'KSamplerAdvanced', category: 'sampling' },
    { name: 'Load Checkpoint', type: 'CheckpointLoaderSimple', category: 'loaders' },
    { name: 'Load Video', type: 'vhs.load', category: 'video' },
    { name: 'Save Video', type: 'vhs.save', category: 'video' },
  ]
  const fieldsOf = (i: Item): SearchField[] => [f(i.name, 3), f(i.type, 2), f(i.category, 1)]

  it('empty query returns the input order unfiltered', () => {
    expect(rankSearch('', items, fieldsOf)).toEqual(items)
  })

  it('non-matches drop; ties keep input (pre-sorted) order', () => {
    const out = rankSearch('video', items, fieldsOf)
    expect(out.map((i) => i.name)).toEqual(['Load Video', 'Save Video'])
  })

  it('respects the limit after ranking', () => {
    const out = rankSearch('a', items, fieldsOf, { limit: 2 })
    expect(out).toHaveLength(2)
  })

  it('orders palette names by exact, prefix, phrase, all words, some words, then metadata without changing empty queries', () => {
    const names = [
      'Load Checkpoint Image Only (img2vid model)', 'Load Image (from Outputs)',
      'Load Image (as Mask)', 'Reload Image', 'Image Load', 'Load Image',
      'Load SAM3D Body Model', 'Load CLIP (Dual)', 'Zeta', 'Beta', 'Unrelated',
    ]
    const nodes = names.map((displayName) => ({
      displayName, type: displayName, category: 'load image',
    }))
    nodes[nodes.length - 1] = { displayName: 'Unrelated', type: 'Unrelated', category: 'other' }
    const options = { nameOf: (node: typeof nodes[number]) => node.displayName }
    expect(rankSearch('  lOaD iMaGe  ', nodes, nodeSearchFields, options).map((node) => node.displayName)).toEqual([
      'Load Image', 'Load Image (as Mask)', 'Load Image (from Outputs)', 'Reload Image',
      'Image Load', 'Load Checkpoint Image Only (img2vid model)',
      'Load CLIP (Dual)', 'Load SAM3D Body Model', 'Beta', 'Zeta',
    ])
    expect(rankSearch('load image', nodes, nodeSearchFields, { ...options, limit: 1 })).toEqual([nodes[5]])
    expect(rankSearch('  ', nodes, nodeSearchFields, options)).toEqual(nodes)
    const upscale = [
      'KSampler', 'Save Image', 'VAE Decode', 'Load Image', 'Load SAM3D Body Model',
      'Load Checkpoint Image Only (img2vid model)', 'Load Latent Upscale Model', 'Load Upscale Model',
      'Load CLIP (Dual)',
    ].map((displayName) => ({
      displayName, type: displayName, category: 'load upscale model',
    }))
    expect(rankSearch('Load Upscale Model', upscale, nodeSearchFields, options).map((node) => node.displayName)).toEqual([
      'Load Upscale Model', 'Load Latent Upscale Model', 'Load SAM3D Body Model',
      'Load Checkpoint Image Only (img2vid model)', 'Load Image', 'Load CLIP (Dual)',
      'KSampler', 'Save Image', 'VAE Decode',
    ])
  })

})

describe('node search terms', () => {
  it('finds mistyped and reordered node names without losing exact priority or eligibility', () => {
    const nodes = [
      { displayName: 'Load Image (Mask)', type: 'mask', category: 'image' },
      { displayName: 'Load Image', type: 'image', category: 'image' },
      { displayName: 'KSampler', type: 'sampler', category: 'sampling' },
      { displayName: 'VAE Decode', type: 'decode', category: 'latent' },
      { displayName: 'Upscale Image', type: 'upscale', category: 'image' },
      { displayName: 'Unrelated', type: 'other', category: 'other', searchTerms: ['load image'] },
      { displayName: 'Load GLIGEN Model', type: 'gligen', category: 'model' },
    ]
    const search = createNodeSearch(nodes, nodeSearchFields, (node) => node.displayName)
    for (const query of ['load iamge', 'load imge', 'load immage', 'load imafe', 'image load', 'lo im', 'load image']) {
      expect(search(query).slice(0, 2).map((node) => node.type), query).toEqual(['image', 'mask'])
    }
    expect(search('ksmapler')[0]?.type).toBe('sampler')
    expect(search('vae dec')[0]?.type).toBe('decode')
    expect(search('upscal')[0]?.type).toBe('upscale')
    expect(search('kslr')).toEqual([])
    expect(search('load banana')).toEqual([])
    expect(search('load imge').some((node) => node.type === 'gligen')).toBe(false)
    expect(search('load-image')).toEqual([])
    expect(search('(').map((node) => node.type)).toEqual(['mask'])
    expect(search('load image', { filter: (node) => node.type !== 'image', limit: 1 })).toEqual([nodes[0]])
    expect(search('')).toEqual(nodes)
  })

  it('finds a node by a search term but ranks an exact display name above it', () => {
    const nodes = [
      { displayName: 'CheckpointLoaderSimple', type: 'test.direct', category: 'test' },
      { displayName: 'Load Checkpoint', type: 'dinkster.load_checkpoint', category: 'loaders', searchTerms: ['CheckpointLoaderSimple'] },
    ]
    expect(rankSearch('CheckpointLoaderSimple', nodes, nodeSearchFields).map((node) => node.type)).toEqual([
      'test.direct',
      'dinkster.load_checkpoint',
    ])
    const search = createNodeSearch(nodes, nodeSearchFields, (node) => node.displayName)
    expect(search('CheckpointLoaderSimple')).toEqual(nodes)
    expect(search('Load Checkpoint')).toContain(nodes[1])
    expect(search('CheckpointLoaderSimple', { filter: (node) => node.type !== 'test.direct' }))
      .toEqual([nodes[1]])
    const withoutAlias = [{ ...nodes[1]!, searchTerms: [] }]
    expect(createNodeSearch(withoutAlias, nodeSearchFields, (node) => node.displayName)('CheckpointLoaderSimple'))
      .toEqual([])
  })
})
