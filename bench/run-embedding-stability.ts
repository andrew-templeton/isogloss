#!/usr/bin/env npx tsx
/**
 * Why did one arm of run-boundary-mapping move when nothing on its path changed?
 *
 * Re-running that bench after adding a fifth arm reproduced rawNN,
 * prefixedSource and prefixedBoth to the bit, and moved `residual` on 4 of 48
 * queries (top-1 0.167 -> 0.188). Nothing in the residual arm's code changed.
 * Two mechanisms could do that and they call for opposite fixes:
 *
 *   H1  call-to-call nondeterminism. The same batch sent twice comes back
 *       slightly different, and the residual arm amplifies that noise because
 *       it subtracts two vectors before comparing them.
 *       Fix: cache or pin the vectors; no arithmetic change helps.
 *
 *   H2  batch-composition sensitivity. Appending the definition texts to the
 *       batch changed the OTHER texts' vectors, because something upstream
 *       (padding, tiling, reduction order) depends on what it is batched with.
 *       Fix: freeze batch composition, or stop treating a batch as a pure map.
 *
 * They are separable, so this bench separates them rather than asserting one:
 *
 *   A  the original four-segment batch                    | A vs B tests H1
 *   B  the same batch, sent again in the same process     | A vs C tests H2
 *   C  the five-segment batch (definitions appended)      |
 *   D  every text embedded alone, one call each           | the batch-size limit
 *
 * D runs on one block only (`lawyer-scientist`), stated because it is a scope
 * choice: it is 64 single-text calls for that block and the same again for each
 * further block, and one block is enough to establish whether batch size
 * matters at all.
 *
 * Then the second question, which is the engineering one: how coarse a
 * quantizer makes the ranking reproduce? Quantizing the EMBEDDING cannot buy
 * this cheaply - with D dimensions and per-component noise e, the expected
 * number of components that land in different buckets at step q is about
 * D * e / q, so bitwise-identical quantized vectors need q >> D * e, which
 * destroys the vector. Quantizing the SCORE can, because cosine averages the
 * noise away: for unit vectors, sd(dot) is about e regardless of D. So the
 * sweep below quantizes scores and breaks ties by candidate index, which is
 * what actually makes a sort reproducible - a tie broken by position is stable,
 * a tie broken by noise is not.
 *
 * The feasible window is 2 * (score noise) < q < (smallest gap you must keep).
 * Below the window, noise still crosses bucket boundaries. Above it, the
 * quantizer erases real distinctions and the deterministic tie-break decides
 * them arbitrarily - reproducible and wrong. If the window is empty for an arm,
 * that arm's ranking is not determined at the resolution its own scores live
 * at, and no quantizer rescues it. The sweep reports accuracy alongside
 * reproducibility at every step so that trade is visible rather than argued.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-embedding-stability.ts
 *
 * Results land in bench/results/embedding-stability.json, charted to
 * assets/embedding-stability.svg.
 *
 * ---
 *
 * WHAT IT FOUND (2026-08-08, openai:text-embedding-3-large, 92 calls)
 *
 * 1. It is not float32 arithmetic. Per-component drift on identical input runs
 *    2.4e-4 to 6.9e-3 (max abs). Float32 has ~24 bits of mantissa, so rounding
 *    a component of size ~1e-2 is ~6e-10 - seven orders of magnitude too small
 *    to be the cause. The provider is not returning a deterministic function of
 *    the input text.
 *
 * 2. H1 alone accounts for it; H2 does not survive. A-vs-B, A-vs-C and A-vs-D
 *    all land in the same 2e-4..7e-3 range, and WHICH condition is largest
 *    changes by block (A-vs-B biggest on exec-mleng at 5.1e-3, A-vs-C biggest on
 *    lawyer-scientist at 6.9e-3). If batch composition or batch size added
 *    anything on top of call-to-call variance, that ordering would be stable.
 *    It is not, so freezing batch composition would buy nothing.
 *
 * 3. The residual arm's amplification is real but small, and is NOT the
 *    explanation. |residual| is 0.65..0.73 against |raw| 1.0, i.e. 1.38x..1.53x,
 *    and the resulting score noise (max 5.6e-3) is the same order as every other
 *    arm's (3.0e-3..4.8e-3). An earlier version of this comment said the
 *    residual is a difference of near-parallel vectors and that the noise was
 *    invisible to the direct-cosine arms. Both are measured false.
 *
 * 4. What actually discriminates is the RANK MARGIN - the gap from the true
 *    target to whichever candidates flank it, since that is the smallest
 *    perturbation that moves the reported rank:
 *
 *      arm              median target rank   margin / noise   inside the noise
 *      definitionQuery         1                  13.6x             8.3%
 *      prefixedBoth            2                   6.4x            14.6%
 *      rawNN                   2                   5.6x            20.8%
 *      prefixedSource          2                   4.0x            14.6%
 *      residual                7                   0.8x            64.6%
 *
 *    The residual arm parks the target mid-list, in the densest part of the
 *    score distribution, where the flanking gaps sit BELOW the noise floor. Its
 *    irreproducibility is a symptom of its low accuracy, not a separate defect.
 *
 * 5. No quantizer rescues it. The feasible window is empty for every arm: it
 *    needs q > 2 * noise (~7e-3) while the gaps to preserve are 3.5e-4..6.4e-4
 *    at the 5th percentile, so the required step is 14x..34x the gaps it must
 *    keep. The sweep is not even monotonic - rawNN goes 0 disagreements at
 *    q <= 1e-4, then 1 at 1e-3, because quantization CREATES ties that the
 *    positional tie-break then resolves against the true order. At q = 1e-1
 *    residual is still not stable, and top-1 has moved by up to 0.06 in both
 *    directions across arms: reproducible and uninformative.
 *
 * So the fix is not arithmetic. It is a content-addressed embedding cache
 * (hash(model, text) -> vector) so a re-run reads the same vectors, plus a
 * committed digest of those vectors so drift is DETECTED rather than absorbed.
 * The operational rule this yields: an arm whose median rank margin is under
 * ~4x the observed score noise should not be expected to reproduce, and that
 * ratio costs a few cents to measure before trusting any published ranking.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiEmbedder, usageLedger, type Embedder } from '../src/index.js'
import { cosineSimilarity } from '../src/embeddings/embedder.js'

type Pair = { concept: string; termA: string; termB: string }
type Block = {
  id: string
  registerA: string
  registerB: string
  pairs: Pair[]
  hardNegativesB: { term: string }[]
}

const ARMS = ['rawNN', 'prefixedSource', 'prefixedBoth', 'residual', 'definitionQuery'] as const
type Arm = (typeof ARMS)[number]

const CONDITIONS = ['A', 'B', 'C', 'D'] as const
type Condition = (typeof CONDITIONS)[number]

/** Vectors for one block under one condition, already split by segment. */
type Segments = {
  rawA: number[][]
  prefA: number[][]
  rawC: number[][]
  prefC: number[][]
  defA: number[][]
}

const sub = (a: readonly number[], b: readonly number[]): number[] => a.map((x, i) => x - (b[i] as number))
const norm = (a: readonly number[]): number => Math.sqrt(a.reduce((s, x) => s + x * x, 0))

const maxAbsDiff = (a: readonly number[], b: readonly number[]): number =>
  a.reduce((m, x, i) => Math.max(m, Math.abs(x - (b[i] as number))), 0)

const quantile = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) return 0
  const s = [...xs].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] as number
}

/**
 * Ranking with a quantizer and a POSITIONAL tie-break. step === 0 means no
 * quantization, which is what the shipped bench does.
 */
const rankOf = (
  scores: readonly number[],
  targetIndex: number,
  step: number,
): number => {
  const key = step === 0 ? (s: number) => s : (s: number) => Math.round(s / step) * step
  const order = scores
    .map((s, i) => ({ i, q: key(s) }))
    .sort((x, y) => (y.q === x.q ? x.i - y.i : y.q - x.q))
  return order.findIndex((o) => o.i === targetIndex) + 1
}

const segmentsFrom = (vecs: number[][], nA: number, nC: number): Segments => ({
  rawA: vecs.slice(0, nA),
  prefA: vecs.slice(nA, 2 * nA),
  rawC: vecs.slice(2 * nA, 2 * nA + nC),
  prefC: vecs.slice(2 * nA + nC, 2 * nA + 2 * nC),
  defA: vecs.slice(2 * nA + 2 * nC, 3 * nA + 2 * nC),
})

const scoreMatrix = (seg: Segments, arm: Arm): number[][] => {
  const residA = seg.rawA.map((v, i) => sub(seg.prefA[i] as number[], v))
  const residC = seg.rawC.map((v, i) => sub(seg.prefC[i] as number[], v))
  const q: Record<Arm, (i: number) => readonly number[]> = {
    rawNN: (i) => seg.rawA[i] as number[],
    prefixedSource: (i) => seg.prefA[i] as number[],
    prefixedBoth: (i) => seg.prefA[i] as number[],
    residual: (i) => residA[i] as number[],
    definitionQuery: (i) => seg.defA[i] as number[],
  }
  const c: Record<Arm, (j: number) => readonly number[]> = {
    rawNN: (j) => seg.rawC[j] as number[],
    prefixedSource: (j) => seg.rawC[j] as number[],
    prefixedBoth: (j) => seg.prefC[j] as number[],
    residual: (j) => residC[j] as number[],
    definitionQuery: (j) => seg.rawC[j] as number[],
  }
  return seg.rawA.map((_, i) => seg.rawC.map((__, j) => cosineSimilarity(q[arm](i), c[arm](j))))
}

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
  const SINGLETON_BLOCK = 'lawyer-scientist'

  const perBlock: Record<string, Partial<Record<Condition, Segments>>> = {}
  const componentDiffs: { pair: string; blockId: string; maxAbs: number; meanAbs: number }[] = []

  for (const block of corpus.blocks) {
    const candidates = [...block.pairs.map((p) => p.termB), ...block.hardNegativesB.map((n) => n.term)]
    const nA = block.pairs.length
    const nC = candidates.length
    const fourSegment = [
      ...block.pairs.map((p) => p.termA),
      ...block.pairs.map((p) => `${block.registerA}: ${p.termA}`),
      ...candidates,
      ...candidates.map((c) => `${block.registerB}: ${c}`),
    ]
    const definitions = block.pairs.map((p) => p.concept)
    const fiveSegment = [...fourSegment, ...definitions]

    // A and B: identical request, twice. Definitions are fetched separately in
    // A/B so those two conditions carry a full Segments without ever having sent
    // the definitions inside the same batch as the four original segments.
    const a4 = await embedder.embed(fourSegment)
    const aDef = await embedder.embed(definitions)
    const b4 = await embedder.embed(fourSegment)
    const c5 = await embedder.embed(fiveSegment)

    perBlock[block.id] = {
      A: segmentsFrom([...a4, ...aDef], nA, nC),
      B: segmentsFrom([...b4, ...aDef], nA, nC),
      C: segmentsFrom(c5, nA, nC),
    }

    if (block.id === SINGLETON_BLOCK) {
      const singles: number[][] = []
      for (const t of fiveSegment) {
        const [v] = await embedder.embed([t])
        singles.push(v as number[])
      }
      ;(perBlock[block.id] as Partial<Record<Condition, Segments>>)['D'] = segmentsFrom(singles, nA, nC)
    }

    // Component-level agreement, on the four segments the conditions share.
    const dSeg = (perBlock[block.id] as Partial<Record<Condition, Segments>>)['D']
    const dFlat =
      dSeg === undefined ? undefined : [...dSeg.rawA, ...dSeg.prefA, ...dSeg.rawC, ...dSeg.prefC]
    for (const [label, x, y] of ([
      ['A-vs-B (same batch, sent twice)', a4, b4],
      ['A-vs-C (four-segment vs five-segment batch)', a4, c5.slice(0, fourSegment.length)],
      ...(dFlat === undefined ? [] : [['A-vs-D (batch of 64 vs batch of 1)', a4, dFlat] as const]),
    ] as const)) {
      const maxes = x.map((v, i) => maxAbsDiff(v, y[i] as number[]))
      const means = x.map((v, i) =>
        v.reduce((s, q, k) => s + Math.abs(q - ((y[i] as number[])[k] as number)), 0) / v.length,
      )
      componentDiffs.push({
        pair: label,
        blockId: block.id,
        maxAbs: Math.max(...maxes),
        meanAbs: means.reduce((s, m) => s + m, 0) / means.length,
      })
    }
    console.log(`${block.id}: embedded conditions A/B/C${block.id === SINGLETON_BLOCK ? '/D' : ''}`)
  }

  // --- residual amplification: why this arm and not the others --------------
  const residualGeometry = corpus.blocks.map((block) => {
    const seg = (perBlock[block.id] as Record<Condition, Segments>)['A']
    const rA = seg.rawA.map((v, i) => norm(sub(seg.prefA[i] as number[], v)))
    const nRaw = seg.rawA.map((v) => norm(v))
    return {
      blockId: block.id,
      meanRawNorm: nRaw.reduce((s, x) => s + x, 0) / nRaw.length,
      meanResidualNorm: rA.reduce((s, x) => s + x, 0) / rA.length,
      minResidualNorm: Math.min(...rA),
      /** How much a fixed per-component perturbation is magnified by dividing through a short vector. */
      amplification: nRaw.reduce((s, x) => s + x, 0) / nRaw.length / (rA.reduce((s, x) => s + x, 0) / rA.length),
    }
  })

  // --- score noise and gap structure, per arm -------------------------------
  const noiseByArm: Record<string, { maxScoreDelta: number; p99ScoreDelta: number; minAdjacentGap: number; p05AdjacentGap: number }> = {}
  for (const arm of ARMS) {
    const deltas: number[] = []
    const gaps: number[] = []
    for (const block of corpus.blocks) {
      const conds = perBlock[block.id] as Record<Condition, Segments>
      const mA = scoreMatrix(conds['A'], arm)
      for (const other of ['B', 'C'] as const) {
        const mO = scoreMatrix(conds[other], arm)
        mA.forEach((row, i) => row.forEach((s, j) => deltas.push(Math.abs(s - ((mO[i] as number[])[j] as number)))))
      }
      // Adjacent-rank gaps: the distances a quantizer would have to not erase.
      for (const row of mA) {
        const s = [...row].sort((x, y) => y - x)
        for (let k = 0; k + 1 < s.length; k++) gaps.push((s[k] as number) - (s[k + 1] as number))
      }
    }
    noiseByArm[arm] = {
      maxScoreDelta: Math.max(...deltas),
      p99ScoreDelta: quantile(deltas, 0.99),
      minAdjacentGap: Math.min(...gaps),
      p05AdjacentGap: quantile(gaps, 0.05),
    }
  }

  /**
   * The gap the REPORTED RANK depends on. Not the gap to the best candidate:
   * for an arm whose target sits eighth of twenty, the leader is irrelevant and
   * the rank moves when the target swaps with its seventh or ninth neighbour. So
   * the exposure statistic is how far the target sits from whichever candidates
   * flank it in the ordering - the smallest perturbation that moves it one rank.
   *
   * This predicts the observed failure directly: an arm that puts the target at
   * rank 1 with a wide lead is robust at any noise below that lead, and an arm
   * that parks the target mid-list sits in the densest part of the score
   * distribution, where the flanking gaps are small no matter how large the
   * spread of the whole list is.
   */
  const rankMarginByArm = Object.fromEntries(
    ARMS.map((arm) => {
      const noise = (noiseByArm[arm] as { maxScoreDelta: number }).maxScoreDelta
      const margins: number[] = []
      const positions: number[] = []
      for (const block of corpus.blocks) {
        const m = scoreMatrix((perBlock[block.id] as Record<Condition, Segments>)['A'], arm)
        m.forEach((row, i) => {
          const sorted = row.map((s, j) => ({ s, j })).sort((x, y) => y.s - x.s)
          const k = sorted.findIndex((o) => o.j === i)
          const above = k === 0 ? Number.POSITIVE_INFINITY : (sorted[k - 1] as { s: number }).s - (sorted[k] as { s: number }).s
          const below =
            k === sorted.length - 1
              ? Number.POSITIVE_INFINITY
              : (sorted[k] as { s: number }).s - (sorted[k + 1] as { s: number }).s
          margins.push(Math.min(above, below))
          positions.push(k + 1)
        })
      }
      return [
        arm,
        {
          medianRankMargin: quantile(margins, 0.5),
          p10RankMargin: quantile(margins, 0.1),
          medianTargetRank: quantile(positions, 0.5),
          fractionUnderNoise: margins.filter((x) => x < noise).length / margins.length,
          fractionUnderTwiceNoise: margins.filter((x) => x < 2 * noise).length / margins.length,
          marginToNoiseRatio: quantile(margins, 0.5) / noise,
        },
      ]
    }),
  )

  // --- the quantizer sweep --------------------------------------------------
  const STEPS = [0, 1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3, 3e-3, 1e-2, 3e-2, 1e-1]
  const sweep = STEPS.map((step) => {
    const perArm: Record<string, { rankDisagreements: number; top1: number; top3: number; queries: number }> = {}
    for (const arm of ARMS) {
      let disagreements = 0
      let top1 = 0
      let top3 = 0
      let queries = 0
      for (const block of corpus.blocks) {
        const conds = perBlock[block.id] as Record<Condition, Segments>
        const present = (['A', 'B', 'C', 'D'] as const).filter((c) => conds[c] !== undefined)
        const mats = Object.fromEntries(present.map((c) => [c, scoreMatrix(conds[c], arm)])) as Record<
          Condition,
          number[][]
        >
        block.pairs.forEach((_, i) => {
          queries += 1
          const ranks = present.map((c) =>
            rankOf((mats[c] as number[][])[i] as number[], i, step),
          )
          const base = ranks[0] as number
          if (ranks.some((r) => r !== base)) disagreements += 1
          if (base === 1) top1 += 1
          if (base <= 3) top3 += 1
        })
      }
      perArm[arm] = { rankDisagreements: disagreements, top1: top1 / queries, top3: top3 / queries, queries }
    }
    return { step, perArm }
  })

  const firstStable = Object.fromEntries(
    ARMS.map((arm) => {
      const hit = sweep.find((s) => (s.perArm[arm] as { rankDisagreements: number }).rankDisagreements === 0)
      const at = hit === undefined ? null : hit.step
      const acc = hit === undefined ? null : (hit.perArm[arm] as { top1: number; top3: number })
      const unq = sweep[0]?.perArm[arm] as { top1: number; top3: number }
      return [
        arm,
        {
          smallestStableStep: at,
          top1AtThatStep: acc?.top1 ?? null,
          top1Unquantized: unq.top1,
          accuracyCost: acc === null ? null : acc.top1 - unq.top1,
        },
      ]
    }),
  )

  const out = {
    embedder: embedderSpec,
    question:
      'is the residual arm’s instability call-to-call nondeterminism (H1) or batch-composition sensitivity (H2), and what score quantizer makes rankings reproduce?',
    conditions: {
      A: 'original four-segment batch, first call',
      B: 'same four-segment batch, second call (tests H1)',
      C: 'five-segment batch with definitions appended (tests H2)',
      D: `every text embedded alone, one call each - block ${SINGLETON_BLOCK} only`,
    },
    componentDiffs,
    residualGeometry,
    noiseByArm,
    rankMarginByArm,
    quantizerSweep: sweep,
    firstStable,
    quantizerWindowNote:
      'a step is usable when it exceeds twice the observed score noise AND stays under the adjacent-rank gaps that must survive; compare noiseByArm.maxScoreDelta against p05AdjacentGap per arm',
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/embedding-stability.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')

  console.log('\ncomponent-level agreement:')
  for (const d of componentDiffs) console.log(`  ${d.pair} [${d.blockId}]: max |delta| ${d.maxAbs.toExponential(3)}, mean ${d.meanAbs.toExponential(3)}`)
  console.log('\nresidual geometry:')
  for (const g of residualGeometry)
    console.log(`  ${g.blockId}: |raw| ${g.meanRawNorm.toFixed(4)}, |residual| ${g.meanResidualNorm.toFixed(4)} (min ${g.minResidualNorm.toFixed(4)}), amplification ${g.amplification.toFixed(1)}x`)
  console.log('\nscore noise vs gap structure:')
  for (const arm of ARMS) {
    const n = noiseByArm[arm] as { maxScoreDelta: number; p99ScoreDelta: number; minAdjacentGap: number; p05AdjacentGap: number }
    console.log(`  ${arm.padEnd(16)} max noise ${n.maxScoreDelta.toExponential(2)}  p99 ${n.p99ScoreDelta.toExponential(2)}  min gap ${n.minAdjacentGap.toExponential(2)}  p05 gap ${n.p05AdjacentGap.toExponential(2)}`)
  }
  console.log('\nrank margin (gap to the target’s rank-neighbours) vs noise:')
  for (const arm of ARMS) {
    const d = rankMarginByArm[arm] as {
      medianRankMargin: number
      p10RankMargin: number
      medianTargetRank: number
      fractionUnderNoise: number
      marginToNoiseRatio: number
    }
    console.log(
      `  ${arm.padEnd(16)} target sits at rank ${String(d.medianTargetRank).padStart(2)}  median margin ${d.medianRankMargin.toExponential(2)}  margin/noise ${d.marginToNoiseRatio.toFixed(1)}x  under noise: ${(d.fractionUnderNoise * 100).toFixed(1)}%`,
    )
  }
  console.log('\nsmallest score quantizer that reproduces every ranking:')
  console.log(JSON.stringify(firstStable, null, 2))
  console.log(`\nusage: ${JSON.stringify(out.usage)}`)
  console.log('wrote bench/results/embedding-stability.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
