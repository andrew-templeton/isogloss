/**
 * Cross-register collision detection via dense-embedding geometry.
 *
 * The signature of a collision is an UNTRUE ANALOGY. Take the residual pull
 * a register exerts on a term - the vector from the term's ambient point to
 * its register-prefixed point:
 *
 *   r_A(t) = embed("lawyer: falsified")    - embed("falsified")
 *   r_B(t) = embed("scientist: falsified") - embed("falsified")
 *
 * If both registers pull the term in the SAME direction, the prefix is just
 * adding register flavor and the term means the same thing on both sides -
 * a true analogy ("scientist: load-bearing" ~= "architect: load-bearing").
 * If the pulls DIVERGE, the two communities resolve the surface form to
 * different concepts - "falsified" as forged evidence vs a disproven
 * hypothesis. That divergence-of-pulls is the diff-in-diffs statistic.
 *
 * Three statistics are computed per term (calibrate before trusting one):
 *
 * - `crossRegister`: cosine distance between the two register-prefixed
 *   points, dist(embed(A:t), embed(B:t)). The zeroth-order signal.
 * - `didDistance`: the diff-in-diffs - cosine distance between the residual
 *   pulls r_A and r_B as DIRECTIONS. Immune to the shared ambient component
 *   by construction.
 * - `firstOrder`: per-register distance from ambient, dist(embed(X:t),
 *   embed(t)) - how far the register bends the term away from its average
 *   ambient understanding. The ASYMMETRY |d_A - d_B| flags terms one
 *   community reads ambiently while the other has captured them.
 *
 * All prefix-pair artifacts are normalized out by z-scoring against ANCHOR
 * terms (known register-stable) embedded under the same pair.
 */

import type { Embedder } from './embedder.js'
import { cosineDistance } from './embedder.js'

export type RegisterPair = {
  /** Short register/community label, e.g. "a private-equity partner". */
  readonly registerA: string
  readonly registerB: string
}

/** How the register context is prefixed onto the term before embedding. */
export type ProbeStyle = 'minimal' | 'described'

export type ProbeOptions = {
  readonly style?: ProbeStyle
  /**
   * For 'described' probes: a fuller description per register (e.g. an
   * audience persona card). Falls back to the register label.
   */
  readonly describeA?: string
  readonly describeB?: string
}

/** [A-prefixed, B-prefixed, bare] probe strings for one term. */
export const registerProbes = (
  term: string,
  pair: RegisterPair,
  opts: ProbeOptions = {},
): readonly [string, string, string] => {
  const style = opts.style ?? 'minimal'
  if (style === 'minimal') {
    return [`${pair.registerA}: ${term}`, `${pair.registerB}: ${term}`, term]
  }
  const a = opts.describeA ?? pair.registerA
  const b = opts.describeB ?? pair.registerB
  return [
    `How ${a} understands the term "${term}" - what it denotes, in their working vocabulary: ${term}`,
    `How ${b} understands the term "${term}" - what it denotes, in their working vocabulary: ${term}`,
    term,
  ]
}

export type CollisionScore = {
  readonly term: string
  /** dist(embed(A:t), embed(B:t)) - zeroth-order cross-register distance. */
  readonly crossRegister: number
  /** Diff-in-diffs: dist between residual pulls r_A and r_B as directions. */
  readonly didDistance: number
  /** dist(embed(A:t), embed(t)) - register A's bend away from ambient. */
  readonly firstOrderA: number
  readonly firstOrderB: number
  /** |firstOrderA - firstOrderB|: one-sided capture of the term. */
  readonly firstOrderAsymmetry: number
  /** crossRegister in anchor standard deviations above the anchor mean. */
  readonly zCrossRegister: number
  /** didDistance in anchor standard deviations above the anchor mean. */
  readonly zDid: number
}

export type CollisionSweep = {
  readonly scores: readonly CollisionScore[]
  readonly anchors: readonly CollisionScore[]
  readonly anchorMeans: { readonly crossRegister: number; readonly didDistance: number }
  readonly anchorStds: { readonly crossRegister: number; readonly didDistance: number }
}

/**
 * Default anchors: terms whose conceptualization is essentially the same
 * analogical concept across professional registers. Callers with a domain
 * should supply their own; these are a serviceable general-purpose set.
 */
export const defaultAnchors: readonly string[] = [
  'load-bearing',
  'bottleneck',
  'blueprint',
  'threshold',
  'foundation',
  'pipeline',
  'audit',
  'inventory',
]

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

const std = (xs: readonly number[], mu: number): number =>
  Math.sqrt(xs.reduce((a, b) => a + (b - mu) * (b - mu), 0) / xs.length)

const subtract = (a: readonly number[], b: readonly number[]): number[] => {
  if (a.length !== b.length) throw new Error('vector dimension mismatch')
  return a.map((x, i) => x - (b[i] as number))
}

type RawStats = {
  crossRegister: number
  didDistance: number
  firstOrderA: number
  firstOrderB: number
}

const statsFrom = (vA: readonly number[], vB: readonly number[], vBare: readonly number[]): RawStats => {
  const rA = subtract(vA, vBare)
  const rB = subtract(vB, vBare)
  return {
    crossRegister: cosineDistance(vA, vB),
    didDistance: cosineDistance(rA, rB),
    firstOrderA: cosineDistance(vA, vBare),
    firstOrderB: cosineDistance(vB, vBare),
  }
}

/**
 * Scores each term's cross-register geometry, z-normalized against the
 * anchor set embedded under the SAME register pair and probe style. High
 * z on either statistic = collision candidate (the analogy across the
 * boundary is untrue); z near 0 = the term means the same on both sides.
 */
export const sweepCollisions = async (
  embedder: Embedder,
  terms: readonly string[],
  pair: RegisterPair,
  opts: ProbeOptions & { readonly anchors?: readonly string[] } = {},
): Promise<CollisionSweep> => {
  const anchors = opts.anchors ?? defaultAnchors
  if (anchors.length < 3) throw new Error('need at least 3 anchor terms to normalize')
  const all = [...terms, ...anchors]
  const probes = all.flatMap((t) => registerProbes(t, pair, opts))
  const vectors = await embedder.embed(probes)
  const rawOf = (i: number): RawStats =>
    statsFrom(vectors[i * 3] as number[], vectors[i * 3 + 1] as number[], vectors[i * 3 + 2] as number[])

  const anchorRaw = anchors.map((_, j) => rawOf(terms.length + j))
  const anchorMeans = {
    crossRegister: mean(anchorRaw.map((r) => r.crossRegister)),
    didDistance: mean(anchorRaw.map((r) => r.didDistance)),
  }
  const anchorStds = {
    crossRegister: std(anchorRaw.map((r) => r.crossRegister), anchorMeans.crossRegister),
    didDistance: std(anchorRaw.map((r) => r.didDistance), anchorMeans.didDistance),
  }
  const z = (x: number, mu: number, sigma: number): number => (sigma === 0 ? 0 : (x - mu) / sigma)

  const score = (term: string, raw: RawStats): CollisionScore => ({
    term,
    ...raw,
    firstOrderAsymmetry: Math.abs(raw.firstOrderA - raw.firstOrderB),
    zCrossRegister: z(raw.crossRegister, anchorMeans.crossRegister, anchorStds.crossRegister),
    zDid: z(raw.didDistance, anchorMeans.didDistance, anchorStds.didDistance),
  })

  return {
    scores: terms.map((t, i) => score(t, rawOf(i))),
    anchors: anchors.map((t, j) => score(t, anchorRaw[j] as RawStats)),
    anchorMeans,
    anchorStds,
  }
}

export type BoundaryMapping = {
  readonly candidate: string
  /** Similarity between the A-side reading of the term and the candidate. */
  readonly similarity: number
}

/**
 * Maps a term ACROSS the isogloss boundary: ranks candidate target-side
 * vocabulary by embedding proximity to the term. The candidates are typically
 * the target audience's Zipf-residual distinctive terms (common in their
 * field, rare ambient) - embed them once, retain, and the mapping becomes
 * direct nearest-neighbor distances.
 *
 * Default is RAW similarity - no register prefix. Measured 2026-08-06 on the
 * frozen term-pair corpus (bench/results/boundary-mapping.json): raw
 * nearest-neighbor retrieves the true cross-register equivalent at 0.875
 * top-3 while the register-prefixed variant loses ground in every block
 * (0.792 pooled, delta -0.083), and residual-to-residual matching collapses
 * outright (0.333) - the residual channel detects THAT a register bends a
 * term, it does not encode WHERE the term lands.
 *
 * `fromRegister` remains as an opt-in for genuinely ambiguous collision terms
 * ("holdout", "control"), where pinning the SOURCE register's reading (the
 * author's intended sense - never the target's misreading) is the point.
 * That disambiguation path is NOT covered by the 2026-08-06 corpus (its
 * queries are register-native phrasings, mostly unambiguous); it stays
 * unmeasured until an ambiguous-query set exists.
 */
export const mapAcrossBoundary = async (
  embedder: Embedder,
  term: string,
  opts: {
    readonly fromRegister?: string
    readonly candidates: readonly string[]
    readonly limit?: number
  },
): Promise<readonly BoundaryMapping[]> => {
  if (opts.candidates.length === 0) return []
  const query = opts.fromRegister === undefined ? term : `${opts.fromRegister}: ${term}`
  const [sourceVec, ...candidateVecs] = await embedder.embed([query, ...opts.candidates])
  const ranked = opts.candidates
    .map((candidate, i) => ({
      candidate,
      similarity: 1 - cosineDistance(sourceVec as number[], candidateVecs[i] as number[]),
    }))
    .sort((a, b) => b.similarity - a.similarity)
  return ranked.slice(0, opts.limit ?? 10)
}
