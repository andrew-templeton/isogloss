import { describe, expect, it } from 'vitest'
import { tokenize, bigrams, normalForms } from '../src/distribution/tokenize.js'
import {
  fromCounts,
  fromText,
  unionTables,
  zipfOf,
  zipfOfMax,
  percentileRanks,
  emptyTable,
} from '../src/distribution/frequency.js'
import { standingOf } from '../src/distribution/residual.js'

describe('tokenize', () => {
  it('preserves offsets', () => {
    const text = 'The classifier decays.'
    const tokens = tokenize(text)
    expect(tokens.map((t) => t.term)).toEqual(['the', 'classifier', 'decays'])
    for (const t of tokens) {
      expect(text.slice(t.start, t.end).toLowerCase()).toBe(t.term)
    }
  })

  it('keeps hyphenated words and apostrophes together', () => {
    const tokens = tokenize("one-and-done isn't rare")
    expect(tokens[0]?.term).toBe('one-and-done')
    expect(tokens[1]?.term).toBe("isn't")
  })

  it('forms adjacent bigrams with covering spans', () => {
    const text = 'distributional shift happens'
    const bs = bigrams(tokenize(text))
    expect(bs[0]?.term).toBe('distributional shift')
    expect(text.slice(bs[0]?.start ?? 0, bs[0]?.end ?? 0)).toBe('distributional shift')
  })
})

describe('normalForms', () => {
  it('strips plural and inflection suffixes conservatively', () => {
    expect(normalForms('narrows')).toContain('narrow')
    expect(normalForms('replenishing')).toContain('replenish')
    expect(normalForms('studies')).toContain('study')
  })
  it('never splits compounds', () => {
    expect(normalForms('headroom')).not.toContain('head')
  })
})

describe('frequency tables', () => {
  it('is a monoid under union: identity and associativity on counts', () => {
    const a = fromCounts({ alpha: 2, beta: 1 })
    const b = fromCounts({ beta: 3, gamma: 5 })
    const c = fromCounts({ gamma: 1 })
    const left = unionTables([{ table: unionTables([{ table: a }, { table: b }]) }, { table: c }])
    const right = unionTables([{ table: a }, { table: unionTables([{ table: b }, { table: c }]) }])
    expect(left.counts).toEqual(right.counts)
    expect(unionTables([{ table: a }, { table: emptyTable }]).counts).toEqual(a.counts)
  })

  it('applies weights', () => {
    const a = fromCounts({ alpha: 2 })
    const merged = unionTables([{ table: a, weight: 3 }])
    expect(merged.counts['alpha']).toBe(6)
  })

  it('computes zipf on the log per-billion scale', () => {
    const t = fromCounts({ common: 999, rare: 1 })
    expect(zipfOf(t, 'common')).toBeGreaterThan(zipfOf(t, 'rare'))
    expect(zipfOf(t, 'absent')).toBe(-Infinity)
    // p = 1e-3 -> zipf = log10(1e-3 * 1e9) = 6
    expect(zipfOf(t, 'rare')).toBeCloseTo(6, 5)
  })

  it('zipfOfMax lets inflections inherit lemma frequency', () => {
    const t = fromCounts({ narrow: 1000, other: 1000000 })
    expect(zipfOfMax(t, 'narrows')).toBeCloseTo(zipfOf(t, 'narrow'), 5)
  })

  it('percentile ranks are in [0,1) and tie-consistent', () => {
    const t = fromCounts({ a: 1, b: 1, c: 10 })
    const ranks = percentileRanks(t)
    expect(ranks['a']).toBe(ranks['b'])
    expect(ranks['c']).toBeGreaterThan(ranks['a'] ?? 1)
  })
})

describe('standingOf', () => {
  // Realistic scale: total ~1e9 tokens so zipf values behave like the real
  // baseline (threshold 3.3 = ~2000 occurrences per billion).
  const ambient = fromCounts({ the: 999_000_000, replenishment: 900_000, classifier: 40 })
  const audience = ambient // v0: audience table = ambient overridden by tiers

  it('collision list wins over everything', () => {
    const collisions = new Map([['falsified', [{ misreadAs: 'forged' }]]])
    expect(standingOf('falsified', audience, ambient, new Set(), collisions).standing).toBe('collision')
  })

  it('carries every sense of a term two audiences misread differently', () => {
    // The merged-audience case: one word, two true misreadings. Dropping the
    // second leaves the second reader exactly as misled as before.
    const collisions = new Map([
      [
        'holdout',
        [
          { misreadAs: 'a patient who refuses treatment' },
          { misreadAs: 'a validation split', substituteWith: 'reserved sample' },
        ],
      ],
    ])
    const res = standingOf('holdout', audience, ambient, new Set(), collisions)
    expect(res.standing).toBe('collision')
    expect(res.misreadings).toHaveLength(2)
    // The scalar stays the first sense so pre-merge consumers are unaffected.
    expect(res.misreadAs).toBe('a patient who refuses treatment')
    // ...and the sanctioned replacement is found even on a later sense.
    expect(res.substituteWith).toBe('reserved sample')
  })

  it('native tier whitelists rare terms', () => {
    expect(standingOf('ebitda', audience, ambient, new Set(['ebitda']), new Map()).standing).toBe('native')
  })

  it('splits jargon from plain by ambient frequency', () => {
    const res = standingOf('classifier', audience, ambient, new Set(), new Map())
    expect(res.standing).toBe('jargon')
    const res2 = standingOf('replenishment', audience, ambient, new Set(), new Map())
    expect(res2.standing).toBe('native') // frequent enough in the audience table itself
  })
})
