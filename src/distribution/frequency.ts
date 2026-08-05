/**
 * Frequency tables and the Zipf scale.
 *
 * Tables form a monoid under frequency-additive union, which is the
 * composition law for audience models: a target audience's lexical
 * distribution is a weighted union of representative sub-corpora.
 */

import { normalForms, tokenize } from './tokenize.js'

export type FrequencyTable = {
  readonly total: number
  readonly counts: Readonly<Record<string, number>>
}

export const emptyTable: FrequencyTable = { total: 0, counts: {} }

export const fromCounts = (counts: Readonly<Record<string, number>>): FrequencyTable => {
  let total = 0
  for (const c of Object.values(counts)) total += c
  return { total, counts }
}

export const fromText = (text: string): FrequencyTable => {
  const counts: Record<string, number> = {}
  for (const t of tokenize(text)) counts[t.term] = (counts[t.term] ?? 0) + 1
  return fromCounts(counts)
}

/** Monoid union with optional per-table weights (frequency-additive). */
export const unionTables = (
  entries: readonly { readonly table: FrequencyTable; readonly weight?: number }[],
): FrequencyTable => {
  const counts: Record<string, number> = {}
  for (const { table, weight = 1 } of entries) {
    for (const [term, count] of Object.entries(table.counts)) {
      counts[term] = (counts[term] ?? 0) + count * weight
    }
  }
  return fromCounts(counts)
}

export const probabilityOf = (table: FrequencyTable, term: string): number => {
  if (table.total === 0) return 0
  return (table.counts[term] ?? 0) / table.total
}

/**
 * Zipf value on the log-per-billion scale: log10(p * 1e9).
 * A term at 1 occurrence per billion scores 0; "the" scores ~8.7.
 * Returns -Infinity for absent terms.
 */
export const zipfOf = (table: FrequencyTable, term: string): number => {
  const p = probabilityOf(table, term)
  if (p === 0) return -Infinity
  return Math.log10(p * 1e9)
}

/** Zipf scored at the max over normal forms, so inflections inherit lemmas. */
export const zipfOfMax = (table: FrequencyTable, term: string): number => {
  let best = -Infinity
  for (const form of normalForms(term)) {
    const z = zipfOf(table, form)
    if (z > best) best = z
  }
  return best
}

/**
 * Percentile ranks in [0, 1): the fraction of distinct terms with strictly
 * lower frequency. Size-invariant, so ranks are comparable across corpora
 * of very different sizes; rank_source - rank_target is a per-term residual.
 */
export const percentileRanks = (table: FrequencyTable): Record<string, number> => {
  const terms = Object.keys(table.counts)
  terms.sort((a, b) => (table.counts[a] ?? 0) - (table.counts[b] ?? 0))
  const ranks: Record<string, number> = {}
  let i = 0
  while (i < terms.length) {
    // Ties share the rank of the first member so equal frequencies get equal ranks.
    const freq = table.counts[terms[i] as string]
    let j = i
    while (j < terms.length && table.counts[terms[j] as string] === freq) j++
    for (let k = i; k < j; k++) ranks[terms[k] as string] = i / terms.length
    i = j
  }
  return ranks
}
