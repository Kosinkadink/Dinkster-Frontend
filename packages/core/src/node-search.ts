import uFuzzy from '@leeoniya/ufuzzy'
import type { SearchField } from './search.js'

const fuzzy = new uFuzzy({
  interLft: 2,
  intraMode: 1,
  intraSlice: [0, Infinity],
  intraRules: (term) => {
    const errors = term.length >= 4 ? 1 : 0
    return {
      intraSlice: [0, Infinity],
      intraIns: errors,
      intraSub: errors,
      intraTrn: errors,
      intraDel: errors,
    }
  },
})

/** Whole name words matched by the same bounded typo rules as node search. */
export function nodeSearchWordMatches(
  text: string,
  token: string,
): readonly (readonly [number, number])[] {
  if (token.length < 4 || !/^[a-z0-9]+$/i.test(token)) return []
  const words = [...text.matchAll(/[a-z0-9]+/gi)]
  const matches =
    fuzzy.filter(
      words.map((word) => word[0].toLowerCase()),
      token.toLowerCase(),
    ) ?? []
  return matches.map((index) => {
    const word = words[index]!
    return [word.index, word.index + word[0].length] as const
  })
}

/** Prepare catalog text once; query terms may match different fields in any order. */
export function createNodeSearch<T>(
  items: readonly T[],
  fieldsOf: (item: T) => readonly SearchField[],
  nameOf: (item: T) => string,
): (
  query: string,
  options?: { readonly filter?: (item: T) => boolean; readonly limit?: number },
) => T[] {
  const names = items.map((item) => nameOf(item).toLowerCase())
  const texts: string[] = []
  const fields: { owner: number; weight: number; words: string[] }[] = []
  items.forEach((item, owner) => {
    for (const field of fieldsOf(item)) {
      const text = field.text.toLowerCase()
      texts.push(text)
      fields.push({
        owner,
        weight: field.weight,
        words: text.split(/[^a-z0-9]+/).filter(Boolean),
      })
    }
  })
  return (query, options) => {
    const phrase = query.trim().toLowerCase()
    const limit = options?.limit ?? Infinity
    if (phrase === '')
      return items
        .filter((item) => options?.filter?.(item) ?? true)
        .slice(0, limit)
    const tokens = phrase.split(/\s+/)
    const scores = new Float64Array(items.length)
    const matched = new Uint32Array(items.length)
    const typos = new Uint32Array(items.length)
    for (const token of tokens) {
      const best = new Float64Array(items.length)
      const direct = new Uint8Array(items.length)
      // One regex pass per token, not one regex compilation per node or field.
      const fuzzyMatches = new Set(
        token.length >= 4 && /^[a-z0-9]+$/.test(token)
          ? (fuzzy.filter(texts, token) ?? [])
          : [],
      )
      for (let index = 0; index < texts.length; index++) {
        const field = fields[index]!
        const text = texts[index]!
        const quality =
          text === token
            ? 100
            : text.startsWith(token)
              ? 80
              : field.words.some((word) => word.startsWith(token))
                ? 60
                : text.includes(token)
                  ? 30
                  : fuzzyMatches.has(index)
                    ? 15
                    : 0
        if (quality > 15) direct[field.owner] = 1
        best[field.owner] = Math.max(best[field.owner]!, quality * field.weight)
      }
      for (let i = 0; i < items.length; i++) {
        if (best[i]! > 0) {
          matched[i] = matched[i]! + 1
          scores[i] = scores[i]! + best[i]!
          if (direct[i] === 0) typos[i] = typos[i]! + 1
        }
      }
    }
    const ranked: {
      item: T
      name: string
      tier: number
      words: number
      score: number
      typos: number
    }[] = []
    items.forEach((item, index) => {
      if (
        matched[index] !== tokens.length ||
        !(options?.filter?.(item) ?? true)
      )
        return
      const name = names[index]!
      const words = tokens.filter((token) => name.includes(token)).length
      const tier =
        name === phrase
          ? 0
          : name.startsWith(phrase)
            ? 1
            : name.includes(phrase)
              ? 2
              : words === tokens.length
                ? 3
                : words > 0
                  ? 4
                  : 5
      ranked.push({
        item,
        name,
        tier,
        words,
        score: scores[index]!,
        typos: typos[index]!,
      })
    })
    ranked.sort(
      (a, b) =>
        a.tier - b.tier ||
        a.typos - b.typos ||
        b.words - a.words ||
        b.score - a.score ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name),
    )
    return ranked.slice(0, limit).map(({ item }) => item)
  }
}
