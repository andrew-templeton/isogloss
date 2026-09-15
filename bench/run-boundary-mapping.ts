#!/usr/bin/env npx tsx
/**
 * Boundary-mapping retrieval bench against the frozen term-pair corpus
 * (bench/term-pairs.json - authored geometry-blind by a generator + three
 * adversarial referees, committed BEFORE this script ever ran; see the tree's
 * label-provenance rule on boundary-mapping).
 *
 * Task: for each register-A phrasing, retrieve its register-B equivalent from
 * the block's candidate pool (all true B-side terms + hard negatives).
 *
 * Five arms, all computed from the same embedding batch:
 *   rawNN          cos(embed(termA),                 embed(candidate))          - the falsifier baseline
 *   prefixedSource cos(embed("A: termA"),            embed(candidate))          - the shipped mapAcrossBoundary
 *   prefixedBoth   cos(embed("A: termA"),            embed("B: candidate"))
 *   residual       cos(embed("A: termA")-embed(termA), embed("B: cand")-embed(cand))
 *   definitionQuery cos(embed(concept),              embed(candidate))          - the definition-pivot leg
 *
 * PRE-REGISTERED CRITERIA (written before any scoring ran):
 *   unlock  - shipped arm (prefixedSource) pooled top-3 accuracy >= 0.8, AND
 *             paired delta (prefixedSource - rawNN) on top-3 > 0 with a
 *             stratified bootstrap CI excluding 0.
 *   falsifier - rawNN pooled top-3 >= prefixedSource pooled top-3 (tie or win
 *             for the baseline). Between the two: ambiguous, reported as such.
 *
 * ---------------------------------------------------------------------------
 * The definitionQuery arm: EXPLORATORY, and an upper bound, not an estimate.
 * ---------------------------------------------------------------------------
 *
 * The question it exists to answer: if the pivot for cross-register mapping is
 * a hyperliteral definition rather than the source term, does retrieval of the
 * target term get better? `term-pairs.json` already carries the definitions -
 * the `concept` field on every pair, 8-27 words of register-neutral prose - and
 * no bench has ever embedded them.
 *
 * Two reasons its result is weaker than the four arms above, both stated before
 * it ran:
 *
 * 1. The corpus is SPENT for confirmatory purposes. rawNN's 0.875 pooled top-3
 *    is already known on exactly these queries, so any arm added afterwards is
 *    being scored against a number its author could see. Nothing here can
 *    unlock a node. A win earns one thing only: a fresh frozen corpus.
 *
 * 2. The definitions are ORACLE definitions, not generated ones. The generator
 *    authored (concept, termA, termB) as one triple, so the definition was
 *    written by someone who already knew the answer. In production the pivot
 *    would be generated from termA alone, without the target in view. So this
 *    arm measures the ceiling of the pivot, not the pivot.
 *
 * That second bias sets the direction of inference, and it is the opposite of
 * the usual one: a LOSS is decisive (if an oracle definition cannot beat the
 * raw term, a generated one will not), and a WIN is not evidence of operational
 * value on its own. `leakage` below quantifies bias 2 by content-token overlap,
 * and `perArmClean` re-scores every arm on the subset of queries whose
 * definition shares no content token with the target term.
 *
 *   kill      - definitionQuery top-1 <= rawNN top-1 on the leakage-clean
 *               subset. The definition-pivot retrieval leg is dead; stop.
 *   advance   - definitionQuery beats rawNN on BOTH top-1 and top-3 on the
 *               clean subset, with the paired top-3 bootstrap CI excluding 0.
 *               Earns a fresh-corpus confirmatory run, nothing more.
 *   between   - ambiguous; reported as such and not acted on.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-boundary-mapping.ts
 *
 * Results land in bench/results/boundary-mapping.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiEmbedder, usageLedger, type Embedder } from '../src/index.js'
import { cosineSimilarity } from '../src/embeddings/embedder.js'

type Pair = { concept: string; termA: string; termB: string; rationale: string; votes: number }
type HardNegative = { term: string; nearMissForConcept: string; rationale: string; votes: number }
type Block = {
  id: string
  registerA: string
  registerB: string
  pairs: Pair[]
  hardNegativesB: HardNegative[]
}

const ARMS = ['rawNN', 'prefixedSource', 'prefixedBoth', 'residual', 'definitionQuery'] as const
type Arm = (typeof ARMS)[number]

type QueryResult = {
  blockId: string
  termA: string
  termB: string
  /** Rank of the true equivalent per arm (1-based; 1 = retrieved first). */
  ranks: Record<Arm, number>
  /**
   * Content tokens the pair's definition shares with termB. Non-empty means the
   * definitionQuery arm can retrieve this pair by surface overlap rather than by
   * meaning, which is the oracle-authorship bias the arm's header describes.
   */
  defOverlapB: readonly string[]
  /** Same against termA, as the reference rate: some overlap is unavoidable. */
  defOverlapA: readonly string[]
}

/**
 * Content-word overlap, the cheap and conservative leakage measure: lowercase,
 * strip non-letters, drop a closed-class stoplist, compare stems truncated at 5
 * characters so "provenance"/"provenances" and "cause"/"causation" both count as
 * overlap. Over-counting is the safe direction here - it shrinks the clean
 * subset and makes the arm's headline harder to earn, never easier.
 */
const STOP = new Set(
  ('a an the of to in on for by with from as at is are was were be been being that which who whom whose this these those' +
    ' and or but not no nor if then than when while it its into over under out up down about between within without' +
    ' has have had do does did can could will would shall should may might must one two both each any all some such' +
    ' more most other another same different thing things something what how why where whether taken given')
    .split(' '),
)
const contentStems = (s: string): Set<string> =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.slice(0, 5)),
  )

const overlap = (def: string, term: string): string[] => {
  const d = contentStems(def)
  return [...contentStems(term)].filter((w) => d.has(w))
}

const sub = (a: readonly number[], b: readonly number[]): number[] => a.map((x, i) => x - (b[i] as number))

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Stratified (within-block) bootstrap over queries; returns percentile CI of `f` over resamples. */
const bootstrapCi = (
  rows: readonly QueryResult[],
  f: (sample: readonly QueryResult[]) => number,
  reps: number,
  seed: number,
): { lo: number; hi: number } => {
  const byBlock = new Map<string, QueryResult[]>()
  for (const r of rows) {
    const arr = byBlock.get(r.blockId) ?? []
    arr.push(r)
    byBlock.set(r.blockId, arr)
  }
  const rand = lcg(seed)
  const stats: number[] = []
  for (let i = 0; i < reps; i++) {
    const sample: QueryResult[] = []
    for (const arr of byBlock.values()) {
      for (let j = 0; j < arr.length; j++) sample.push(arr[Math.floor(rand() * arr.length)] as QueryResult)
    }
    stats.push(f(sample))
  }
  stats.sort((a, b) => a - b)
  return { lo: stats[Math.floor(reps * 0.025)] as number, hi: stats[Math.floor(reps * 0.975)] as number }
}

const topK = (rows: readonly QueryResult[], arm: Arm, k: number): number =>
  rows.length === 0 ? 0 : rows.filter((r) => r.ranks[arm] <= k).length / rows.length

const main = async (): Promise<void> => {
  const embedderSpec = process.env['ISOGLOSS_EMBEDDER']
  const apiKey = process.env['OPENAI_API_KEY']
  if (embedderSpec === undefined || apiKey === undefined) throw new Error('set ISOGLOSS_EMBEDDER and OPENAI_API_KEY')
  const [prov, ...mrest] = embedderSpec.split(':')
  if (prov !== 'openai') throw new Error(`unsupported embedder provider "${prov}"`)
  const ledger = usageLedger()
  const embedder: Embedder = openAiEmbedder({ apiKey, model: mrest.join(':'), onUsage: ledger.onUsage })

  const corpus = JSON.parse(await readFile(new URL('./term-pairs.json', import.meta.url), 'utf8')) as {
    blocks: Block[]
  }

  const rows: QueryResult[] = []
  for (const block of corpus.blocks) {
    const candidates = [...block.pairs.map((p) => p.termB), ...block.hardNegativesB.map((n) => n.term)]
    // One batch per block: raw + prefixed for both sides.
    // Definitions are appended AFTER the four original segments, so the slice
    // offsets of the pre-existing arms are untouched.
    const texts = [
      ...block.pairs.map((p) => p.termA),
      ...block.pairs.map((p) => `${block.registerA}: ${p.termA}`),
      ...candidates,
      ...candidates.map((c) => `${block.registerB}: ${c}`),
      ...block.pairs.map((p) => p.concept),
    ]
    const vecs = await embedder.embed(texts)
    const nA = block.pairs.length
    const nC = candidates.length
    const rawA = vecs.slice(0, nA)
    const prefA = vecs.slice(nA, 2 * nA)
    const rawC = vecs.slice(2 * nA, 2 * nA + nC)
    const prefC = vecs.slice(2 * nA + nC, 2 * nA + 2 * nC)
    const defA = vecs.slice(2 * nA + 2 * nC, 3 * nA + 2 * nC)
    const residA = rawA.map((v, i) => sub(prefA[i] as number[], v))
    const residC = rawC.map((v, i) => sub(prefC[i] as number[], v))

    const score: Record<Arm, (qi: number, ci: number) => number> = {
      rawNN: (qi, ci) => cosineSimilarity(rawA[qi] as number[], rawC[ci] as number[]),
      prefixedSource: (qi, ci) => cosineSimilarity(prefA[qi] as number[], rawC[ci] as number[]),
      prefixedBoth: (qi, ci) => cosineSimilarity(prefA[qi] as number[], prefC[ci] as number[]),
      residual: (qi, ci) => cosineSimilarity(residA[qi] as number[], residC[ci] as number[]),
      definitionQuery: (qi, ci) => cosineSimilarity(defA[qi] as number[], rawC[ci] as number[]),
    }

    block.pairs.forEach((pair, qi) => {
      const ranks = {} as Record<Arm, number>
      for (const arm of ARMS) {
        const scored = candidates
          .map((c, ci) => ({ c, s: score[arm](qi, ci) }))
          .sort((a, b) => b.s - a.s)
        ranks[arm] = scored.findIndex((x) => x.c === pair.termB) + 1
      }
      rows.push({
        blockId: block.id,
        termA: pair.termA,
        termB: pair.termB,
        ranks,
        defOverlapB: overlap(pair.concept, pair.termB),
        defOverlapA: overlap(pair.concept, pair.termA),
      })
    })
    console.log(`${block.id}: ${block.pairs.length} queries over ${nC} candidates`)
  }

  const perArm = Object.fromEntries(
    ARMS.map((arm) => [
      arm,
      {
        top1: topK(rows, arm, 1),
        top3: topK(rows, arm, 3),
        top3Ci: bootstrapCi(rows, (s) => topK(s, arm, 3), 2000, 0xc0ffee),
        meanRank: rows.reduce((a, r) => a + r.ranks[arm], 0) / rows.length,
      },
    ]),
  )

  const deltas = Object.fromEntries(
    (['prefixedSource', 'prefixedBoth', 'residual'] as const).map((arm, i) => {
      const d = (s: readonly QueryResult[]) => topK(s, arm, 3) - topK(s, 'rawNN', 3)
      return [`${arm}-minus-rawNN`, { top3Delta: d(rows), ci: bootstrapCi(rows, d, 2000, 0xbeef00 + i) }]
    }),
  )

  const shippedTop3 = topK(rows, 'prefixedSource', 3)
  const rawTop3 = topK(rows, 'rawNN', 3)
  const deltaCi = (deltas['prefixedSource-minus-rawNN'] as { ci: { lo: number; hi: number } }).ci
  const preRegistered = {
    unlockCriterion:
      'prefixedSource pooled top-3 >= 0.8 AND paired top-3 delta (prefixedSource - rawNN) > 0 with stratified bootstrap CI excluding 0',
    falsifierCriterion: 'rawNN pooled top-3 >= prefixedSource pooled top-3',
    unlockMet: shippedTop3 >= 0.8 && deltaCi.lo > 0,
    falsifierFired: rawTop3 >= shippedTop3,
  }

  // --- definitionQuery: leakage accounting and the clean-subset read ---------
  const clean = rows.filter((r) => r.defOverlapB.length === 0)
  const defDelta = (s: readonly QueryResult[]) => topK(s, 'definitionQuery', 3) - topK(s, 'rawNN', 3)
  const perArmClean = Object.fromEntries(
    ARMS.map((arm) => [arm, { top1: topK(clean, arm, 1), top3: topK(clean, arm, 3) }]),
  )
  const cleanDefTop1 = topK(clean, 'definitionQuery', 1)
  const cleanRawTop1 = topK(clean, 'rawNN', 1)
  const cleanDefTop3 = topK(clean, 'definitionQuery', 3)
  const cleanRawTop3 = topK(clean, 'rawNN', 3)
  const cleanDeltaCi = clean.length === 0 ? { lo: 0, hi: 0 } : bootstrapCi(clean, defDelta, 2000, 0xdef123)
  const definitionPivot = {
    status: 'exploratory - corpus already spent by the four original arms; cannot unlock a node',
    biasDirection:
      'definitions were authored jointly with termA and termB, so this arm is an ORACLE upper bound; a loss is decisive, a win is not evidence of operational value',
    leakage: {
      queriesTotal: rows.length,
      sharingAnyStemWithTarget: rows.length - clean.length,
      sharingAnyStemWithSource: rows.filter((r) => r.defOverlapA.length > 0).length,
      cleanSubsetSize: clean.length,
      examples: rows
        .filter((r) => r.defOverlapB.length > 0)
        .slice(0, 8)
        .map((r) => ({ termA: r.termA, termB: r.termB, sharedStems: r.defOverlapB })),
    },
    killCriterion: 'definitionQuery top-1 <= rawNN top-1 on the leakage-clean subset',
    advanceCriterion:
      'definitionQuery > rawNN on BOTH top-1 and top-3 on the clean subset, paired top-3 bootstrap CI excluding 0',
    cleanSubset: {
      n: clean.length,
      definitionQuery: { top1: cleanDefTop1, top3: cleanDefTop3 },
      rawNN: { top1: cleanRawTop1, top3: cleanRawTop3 },
      top3Delta: cleanDefTop3 - cleanRawTop3,
      top3DeltaCi: cleanDeltaCi,
    },
    killFired: cleanDefTop1 <= cleanRawTop1,
    advanceMet:
      cleanDefTop1 > cleanRawTop1 && cleanDefTop3 > cleanRawTop3 && cleanDeltaCi.lo > 0,
  }

  const out = {
    embedder: embedderSpec,
    corpus: 'bench/term-pairs.json (frozen + committed before this run)',
    design:
      'per register-A phrasing, retrieve the register-B equivalent from the block candidate pool (true B terms + hard negatives); 4 arms from one embedding batch',
    queries: rows.length,
    candidatesPerBlock: Object.fromEntries(
      corpus.blocks.map((b) => [b.id, b.pairs.length + b.hardNegativesB.length]),
    ),
    preRegistered,
    perArm,
    deltas,
    definitionPivot,
    perArmCleanSubset: perArmClean,
    perBlock: Object.fromEntries(
      corpus.blocks.map((b) => {
        const blockRows = rows.filter((r) => r.blockId === b.id)
        return [b.id, Object.fromEntries(ARMS.map((arm) => [arm, { top1: topK(blockRows, arm, 1), top3: topK(blockRows, arm, 3) }]))]
      }),
    ),
    rows,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/boundary-mapping.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('\nper-arm:', JSON.stringify(perArm, null, 2))
  console.log('pre-registered:', JSON.stringify(preRegistered, null, 2))
  console.log(
    'definition pivot:',
    JSON.stringify({ ...definitionPivot, leakage: { ...definitionPivot.leakage, examples: undefined } }, null, 2),
  )
  console.log('wrote bench/results/boundary-mapping.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
