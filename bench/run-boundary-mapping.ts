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
 * Four arms, all computed from the same embedding batch:
 *   rawNN          cos(embed(termA),                 embed(candidate))          - the falsifier baseline
 *   prefixedSource cos(embed("A: termA"),            embed(candidate))          - the shipped mapAcrossBoundary
 *   prefixedBoth   cos(embed("A: termA"),            embed("B: candidate"))
 *   residual       cos(embed("A: termA")-embed(termA), embed("B: cand")-embed(cand))
 *
 * PRE-REGISTERED CRITERIA (written before any scoring ran):
 *   unlock  - shipped arm (prefixedSource) pooled top-3 accuracy >= 0.8, AND
 *             paired delta (prefixedSource - rawNN) on top-3 > 0 with a
 *             stratified bootstrap CI excluding 0.
 *   falsifier - rawNN pooled top-3 >= prefixedSource pooled top-3 (tie or win
 *             for the baseline). Between the two: ambiguous, reported as such.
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

const ARMS = ['rawNN', 'prefixedSource', 'prefixedBoth', 'residual'] as const
type Arm = (typeof ARMS)[number]

type QueryResult = {
  blockId: string
  termA: string
  termB: string
  /** Rank of the true equivalent per arm (1-based; 1 = retrieved first). */
  ranks: Record<Arm, number>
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
    const texts = [
      ...block.pairs.map((p) => p.termA),
      ...block.pairs.map((p) => `${block.registerA}: ${p.termA}`),
      ...candidates,
      ...candidates.map((c) => `${block.registerB}: ${c}`),
    ]
    const vecs = await embedder.embed(texts)
    const nA = block.pairs.length
    const nC = candidates.length
    const rawA = vecs.slice(0, nA)
    const prefA = vecs.slice(nA, 2 * nA)
    const rawC = vecs.slice(2 * nA, 2 * nA + nC)
    const prefC = vecs.slice(2 * nA + nC, 2 * nA + 2 * nC)
    const residA = rawA.map((v, i) => sub(prefA[i] as number[], v))
    const residC = rawC.map((v, i) => sub(prefC[i] as number[], v))

    const score: Record<Arm, (qi: number, ci: number) => number> = {
      rawNN: (qi, ci) => cosineSimilarity(rawA[qi] as number[], rawC[ci] as number[]),
      prefixedSource: (qi, ci) => cosineSimilarity(prefA[qi] as number[], rawC[ci] as number[]),
      prefixedBoth: (qi, ci) => cosineSimilarity(prefA[qi] as number[], prefC[ci] as number[]),
      residual: (qi, ci) => cosineSimilarity(residA[qi] as number[], residC[ci] as number[]),
    }

    block.pairs.forEach((pair, qi) => {
      const ranks = {} as Record<Arm, number>
      for (const arm of ARMS) {
        const scored = candidates
          .map((c, ci) => ({ c, s: score[arm](qi, ci) }))
          .sort((a, b) => b.s - a.s)
        ranks[arm] = scored.findIndex((x) => x.c === pair.termB) + 1
      }
      rows.push({ blockId: block.id, termA: pair.termA, termB: pair.termB, ranks })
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
  console.log('wrote bench/results/boundary-mapping.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
