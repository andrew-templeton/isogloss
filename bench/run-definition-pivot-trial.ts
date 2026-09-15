#!/usr/bin/env npx tsx
/**
 * CONFIRMATORY TRIAL: does a definition make a better cross-register query than
 * the term itself, when the definition has to be generated rather than known?
 *
 * ---------------------------------------------------------------------------
 * PRE-REGISTRATION. Written and committed before any embedding call in this
 * file has ever run, against a corpus (`term-pairs-v2.json`) that has never
 * been scored by anything.
 * ---------------------------------------------------------------------------
 *
 * WHAT THE v0.5 RUN LEFT OPEN
 *
 * On the spent corpus, `definitionQuery` reached top-1 0.694 against raw
 * nearest-neighbor's 0.556 on the leakage-clean subset. Its pre-registered
 * advance criterion was on top-3, which had 14% headroom left and could not
 * resolve anything; on top-1 the delta was +0.139 with an interval straddling
 * zero. Neither the kill nor the advance fired. Two objections stand between
 * that number and a decision, and this trial is built to answer both:
 *
 *   O1  The definitions were ORACLE definitions - the corpus author wrote
 *       (concept, termA, termB) as one triple, so every definition was written
 *       by someone who already knew the answer.
 *   O2  The corpus was SPENT - four arms had already been scored on it.
 *
 * ARMS
 *
 *   rawNN                 the source term, embedded bare               (baseline)
 *   prefixedSource        "<register>: <term>"                          (shipped)
 *   prefixedBoth          register prefix on both sides
 *   oracleDefinition      the corpus's `concept` field                 (ceiling)
 *   generatedDefinition   a definition produced from termA alone       (TREATMENT)
 *
 * `residual` is not carried forward. It was last on accuracy and its ranking is
 * not reproducible at the resolution its own scores live at (see
 * run-embedding-stability.ts); rerunning it would only add noise to this table.
 *
 * PRIMARY HYPOTHESIS (decides advance / kill)
 *
 *   H_primary: generatedDefinition beats rawNN on top-1.
 *   Statistic: top-1 accuracy delta, paired, stratified (within-block)
 *              bootstrap, 20000 resamples, 95% percentile interval.
 *   ADVANCE iff delta > 0 and the interval excludes 0.
 *   KILL     iff delta <= 0. An oracle definition that could not clearly beat a
 *            bare term is one thing; a generated one that cannot beat it at all
 *            settles the production question, and the pivot is dead.
 *   Between the two (delta > 0, interval includes 0): ambiguous, and it stays
 *   ambiguous. No second statistic gets promoted after the fact this time. That
 *   is the mistake v0.5 made and it is named here so it cannot be repeated
 *   silently.
 *
 * SECONDARY HYPOTHESIS (does not decide advance / kill)
 *
 *   H_interaction: the pivot buys accuracy by discarding surface form, so it
 *                  helps most where the two registers' surface forms are least
 *                  alike and can HURT where they are alike.
 *   Statistic: Spearman rho between cosine(termA, termB) - the surface
 *              similarity of the pair, measured on the same instrument - and
 *              per-query rank improvement (rank_rawNN - rank_generatedDefinition).
 *   CONFIRMED iff rho < 0 and the Bonferroni-corrected 97.5% interval excludes 0.
 *   The correction is applied because this is the second of two pre-registered
 *   tests on one dataset. The uncorrected 95% interval is reported alongside so
 *   the reader can apply either standard, but the confirmation claim uses the
 *   corrected one.
 *
 * THE ORACLE PREMIUM (measured, not hypothesised)
 *
 *   oracleDefinition top-1 minus generatedDefinition top-1, with a paired
 *   interval. This is the part of the v0.5 number that came from the author
 *   having seen the answer. It separates O1 from O2: the oracle arm runs on the
 *   SAME fresh corpus as the generated arm, so any difference between them is
 *   authorship, and any difference between this corpus's oracle arm and v0.5's
 *   is the corpus.
 *
 * LEAKAGE, AND WHY IT IS NOT HANDLED THE SAME WAY IN BOTH ARMS
 *
 * v0.5 restricted its headline to queries whose definition shared no content
 * stem with the target term. That restriction is right for an ORACLE definition,
 * where shared surface is evidence the author was copying the answer. It is
 * WRONG for a generated definition: that generator never saw termB, so any word
 * it shares with termB was arrived at independently, and discarding those
 * queries would throw away the pivot's genuine successes and bias the treatment
 * arm downward. So, pre-registered:
 *
 *   - the generated arm's primary statistic is computed on ALL queries;
 *   - overlap for the generated arm is reported descriptively, as convergence;
 *   - the oracle arm additionally reports its clean-subset score, keeping v0.5's
 *     discipline for the arm that discipline was designed for.
 *
 * FALSIFIERS ALREADY LIVE
 *
 *   - Retrieval is not the product. Every arm here ranks a target vocabulary by
 *     proximity; none of them checks that the substitution preserves the claim,
 *     which is `verify/equivalence.ts`'s job and is not exercised by this bench.
 *     A pivot that wins here and fails there is a worse outcome than a loss.
 *   - One instrument, one embedder. A result that holds only on
 *     text-embedding-3-large is a fact about that model.
 *   - The generated definitions come from a single author model. Their quality
 *     is a property of that model, and the arm's ceiling moves if it changes.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... \
 *     npx tsx bench/run-definition-pivot-trial.ts
 *
 * Results land in bench/results/definition-pivot-trial.json.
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
  surfaceExpectation: string
  pairs: Pair[]
  hardNegativesB: HardNegative[]
}

const ARMS = ['rawNN', 'prefixedSource', 'prefixedBoth', 'oracleDefinition', 'generatedDefinition'] as const
type Arm = (typeof ARMS)[number]

const BOOTSTRAP_REPS = 20_000

type QueryResult = {
  blockId: string
  termA: string
  termB: string
  generatedDefinition: string
  ranks: Record<Arm, number>
  /** cosine(termA, termB): the moderator in H_interaction, same instrument. */
  surfaceSimilarity: number
  /** rank_rawNN - rank_generatedDefinition. Positive = the pivot helped. */
  rankImprovement: number
  /** Oracle-definition overlap with the target: contamination (author saw termB). */
  oracleOverlapB: readonly string[]
  /** Generated-definition overlap with the target: convergence (author did not). */
  generatedOverlapB: readonly string[]
  /** Same against the source term, as the reference rate. */
  generatedOverlapA: readonly string[]
}

/**
 * Content-word overlap: lowercase, strip non-letters, drop a closed-class
 * stoplist, compare stems truncated at 5 characters. Identical to the measure
 * run-boundary-mapping used, so the two runs' leakage counts are comparable.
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

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Stratified (within-block) bootstrap; percentile interval at the given level. */
const bootstrapCi = (
  rows: readonly QueryResult[],
  f: (sample: readonly QueryResult[]) => number,
  seed: number,
  level = 0.95,
): { lo: number; hi: number } => {
  const byBlock = new Map<string, QueryResult[]>()
  for (const r of rows) {
    const arr = byBlock.get(r.blockId) ?? []
    arr.push(r)
    byBlock.set(r.blockId, arr)
  }
  const rand = lcg(seed)
  const stats: number[] = []
  for (let i = 0; i < BOOTSTRAP_REPS; i++) {
    const sample: QueryResult[] = []
    for (const arr of byBlock.values()) {
      for (let j = 0; j < arr.length; j++) sample.push(arr[Math.floor(rand() * arr.length)] as QueryResult)
    }
    stats.push(f(sample))
  }
  stats.sort((a, b) => a - b)
  const tail = (1 - level) / 2
  return {
    lo: stats[Math.floor(BOOTSTRAP_REPS * tail)] as number,
    hi: stats[Math.min(BOOTSTRAP_REPS - 1, Math.floor(BOOTSTRAP_REPS * (1 - tail)))] as number,
  }
}

const topK = (rows: readonly QueryResult[], arm: Arm, k: number): number =>
  rows.length === 0 ? 0 : rows.filter((r) => r.ranks[arm] <= k).length / rows.length

const meanRank = (rows: readonly QueryResult[], arm: Arm): number =>
  rows.length === 0 ? 0 : rows.reduce((s, r) => s + r.ranks[arm], 0) / rows.length

/** Average ranks, so the many ties in rank-improvement are handled correctly. */
const averageRanks = (xs: readonly number[]): number[] => {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x)
  const out = new Array<number>(xs.length)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j + 1 < order.length && (order[j + 1] as { x: number }).x === (order[i] as { x: number }).x) j++
    const avg = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) out[(order[k] as { i: number }).i] = avg
    i = j + 1
  }
  return out
}

/** Spearman rho via Pearson on average ranks; 0 when either side is constant. */
const spearman = (xs: readonly number[], ys: readonly number[]): number => {
  if (xs.length < 3) return 0
  const rx = averageRanks(xs)
  const ry = averageRanks(ys)
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length
  const my = ry.reduce((a, b) => a + b, 0) / ry.length
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < rx.length; i++) {
    const a = (rx[i] as number) - mx
    const b = (ry[i] as number) - my
    num += a * b
    dx += a * a
    dy += b * b
  }
  return dx === 0 || dy === 0 ? 0 : num / Math.sqrt(dx * dy)
}

const main = async (): Promise<void> => {
  const embedderSpec = process.env['ISOGLOSS_EMBEDDER']
  const apiKey = process.env['OPENAI_API_KEY']
  if (embedderSpec === undefined || apiKey === undefined) throw new Error('set ISOGLOSS_EMBEDDER and OPENAI_API_KEY')
  const [prov, ...mrest] = embedderSpec.split(':')
  if (prov !== 'openai') throw new Error(`unsupported embedder provider "${prov}"`)
  const ledger = usageLedger()
  const embedder: Embedder = openAiEmbedder({ apiKey, model: mrest.join(':'), onUsage: ledger.onUsage })

  const corpus = JSON.parse(await readFile(new URL('./term-pairs-v2.json', import.meta.url), 'utf8')) as {
    design: string
    generatedBy: string
    blocks: Block[]
  }
  const defs = JSON.parse(await readFile(new URL('./definitions-v2.json', import.meta.url), 'utf8')) as {
    generatedBy: string
    definitions: { blockId: string; termA: string; definition: string }[]
  }
  const defOf = new Map(defs.definitions.map((d) => [`${d.blockId} ${d.termA}`, d.definition]))

  const rows: QueryResult[] = []
  for (const block of corpus.blocks) {
    const candidates = [...block.pairs.map((p) => p.termB), ...block.hardNegativesB.map((n) => n.term)]
    const generated = block.pairs.map((p) => {
      const d = defOf.get(`${block.id} ${p.termA}`)
      if (d === undefined) throw new Error(`no generated definition for ${block.id} / ${p.termA}`)
      return d
    })
    // One batch per block, six segments in a fixed order.
    const texts = [
      ...block.pairs.map((p) => p.termA),
      ...block.pairs.map((p) => `${block.registerA}: ${p.termA}`),
      ...candidates,
      ...candidates.map((c) => `${block.registerB}: ${c}`),
      ...block.pairs.map((p) => p.concept),
      ...generated,
    ]
    const vecs = await embedder.embed(texts)
    const nA = block.pairs.length
    const nC = candidates.length
    const rawA = vecs.slice(0, nA)
    const prefA = vecs.slice(nA, 2 * nA)
    const rawC = vecs.slice(2 * nA, 2 * nA + nC)
    const prefC = vecs.slice(2 * nA + nC, 2 * nA + 2 * nC)
    const oracleA = vecs.slice(2 * nA + 2 * nC, 3 * nA + 2 * nC)
    const genA = vecs.slice(3 * nA + 2 * nC, 4 * nA + 2 * nC)

    const score: Record<Arm, (qi: number, ci: number) => number> = {
      rawNN: (qi, ci) => cosineSimilarity(rawA[qi] as number[], rawC[ci] as number[]),
      prefixedSource: (qi, ci) => cosineSimilarity(prefA[qi] as number[], rawC[ci] as number[]),
      prefixedBoth: (qi, ci) => cosineSimilarity(prefA[qi] as number[], prefC[ci] as number[]),
      oracleDefinition: (qi, ci) => cosineSimilarity(oracleA[qi] as number[], rawC[ci] as number[]),
      generatedDefinition: (qi, ci) => cosineSimilarity(genA[qi] as number[], rawC[ci] as number[]),
    }

    for (let qi = 0; qi < nA; qi++) {
      const pair = block.pairs[qi] as Pair
      const ranks = Object.fromEntries(
        ARMS.map((arm) => {
          const scored = candidates.map((_, ci) => ({ ci, s: score[arm](qi, ci) })).sort((a, b) => b.s - a.s)
          return [arm, scored.findIndex((x) => x.ci === qi) + 1]
        }),
      ) as Record<Arm, number>
      const gen = generated[qi] as string
      rows.push({
        blockId: block.id,
        termA: pair.termA,
        termB: pair.termB,
        generatedDefinition: gen,
        ranks,
        surfaceSimilarity: cosineSimilarity(rawA[qi] as number[], rawC[qi] as number[]),
        rankImprovement: ranks.rawNN - ranks.generatedDefinition,
        oracleOverlapB: overlap(pair.concept, pair.termB),
        generatedOverlapB: overlap(gen, pair.termB),
        generatedOverlapA: overlap(gen, pair.termA),
      })
    }
  }

  const perArm = Object.fromEntries(
    ARMS.map((arm) => [
      arm,
      {
        top1: topK(rows, arm, 1),
        top3: topK(rows, arm, 3),
        meanRank: meanRank(rows, arm),
        top1Ci: bootstrapCi(rows, (s) => topK(s, arm, 1), 0xA11 + arm.length),
      },
    ]),
  )

  // --- PRIMARY -------------------------------------------------------------
  const primaryDelta = topK(rows, 'generatedDefinition', 1) - topK(rows, 'rawNN', 1)
  const primaryCi = bootstrapCi(rows, (s) => topK(s, 'generatedDefinition', 1) - topK(s, 'rawNN', 1), 0xC0FFEE)
  const killFired = primaryDelta <= 0
  const advanceMet = primaryDelta > 0 && primaryCi.lo > 0
  const primary = {
    hypothesis: 'generatedDefinition top-1 > rawNN top-1',
    delta: primaryDelta,
    ci95: primaryCi,
    killFired,
    advanceMet,
    verdict: killFired ? 'killed' : advanceMet ? 'advanced' : 'ambiguous',
    note: 'computed on ALL queries: the generated definitions never saw termB, so surface overlap with it is convergence rather than contamination',
  }

  // --- SECONDARY: the interaction ------------------------------------------
  const rho = spearman(
    rows.map((r) => r.surfaceSimilarity),
    rows.map((r) => r.rankImprovement),
  )
  const rhoStat = (s: readonly QueryResult[]): number =>
    spearman(
      s.map((r) => r.surfaceSimilarity),
      s.map((r) => r.rankImprovement),
    )
  const rhoCi95 = bootstrapCi(rows, rhoStat, 0x5EA12)
  const rhoCi975 = bootstrapCi(rows, rhoStat, 0x5EA12, 0.975)
  const interaction = {
    hypothesis:
      'Spearman rho(cosine(termA, termB), rank_rawNN - rank_generatedDefinition) < 0: the pivot helps most where the surface forms are least alike',
    rho,
    ci95: rhoCi95,
    ci975Bonferroni: rhoCi975,
    confirmed: rho < 0 && rhoCi975.hi < 0,
    note: '97.5% interval is the Bonferroni correction for two pre-registered tests on one dataset; the confirmation claim uses it',
  }

  // --- The oracle premium, and the corpus effect ----------------------------
  const oraclePremium = {
    delta: topK(rows, 'oracleDefinition', 1) - topK(rows, 'generatedDefinition', 1),
    ci95: bootstrapCi(rows, (s) => topK(s, 'oracleDefinition', 1) - topK(s, 'generatedDefinition', 1), 0x0AC1E),
    note: 'same corpus, same candidates, same instrument: the only difference is whether the definition author had seen the target term',
  }
  const cleanOracle = rows.filter((r) => r.oracleOverlapB.length === 0)
  const leakage = {
    oracleSharesStemWithTarget: rows.filter((r) => r.oracleOverlapB.length > 0).length,
    generatedSharesStemWithTarget: rows.filter((r) => r.generatedOverlapB.length > 0).length,
    generatedSharesStemWithSource: rows.filter((r) => r.generatedOverlapA.length > 0).length,
    total: rows.length,
    oracleCleanSubset: {
      n: cleanOracle.length,
      rawNNTop1: topK(cleanOracle, 'rawNN', 1),
      oracleTop1: topK(cleanOracle, 'oracleDefinition', 1),
      generatedTop1: topK(cleanOracle, 'generatedDefinition', 1),
    },
  }

  const byBlock = [...new Set(rows.map((r) => r.blockId))].map((id) => {
    const arr = rows.filter((r) => r.blockId === id)
    const block = corpus.blocks.find((b) => b.id === id) as Block
    return {
      blockId: id,
      n: arr.length,
      surfaceExpectation: block.surfaceExpectation,
      meanSurfaceSimilarity: arr.reduce((s, r) => s + r.surfaceSimilarity, 0) / arr.length,
      top1: Object.fromEntries(ARMS.map((arm) => [arm, topK(arr, arm, 1)])) as Record<Arm, number>,
    }
  })

  const out = {
    embedder: embedder.id,
    corpus: { file: 'term-pairs-v2.json', design: corpus.design, generatedBy: corpus.generatedBy },
    definitions: { file: 'definitions-v2.json', generatedBy: defs.generatedBy },
    n: rows.length,
    arms: ARMS,
    perArm,
    primary,
    interaction,
    oraclePremium,
    leakage,
    byBlock,
    rows,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  const dir = new URL('./results/', import.meta.url)
  await mkdir(dir, { recursive: true })
  await writeFile(new URL('./definition-pivot-trial.json', dir), `${JSON.stringify(out, null, 1)}\n`)

  process.stdout.write(`\nn=${rows.length} on ${byBlock.length} fresh blocks, embedder ${embedder.id}\n\n`)
  for (const arm of ARMS) {
    const a = perArm[arm] as { top1: number; top3: number; meanRank: number; top1Ci: { lo: number; hi: number } }
    process.stdout.write(
      `  ${arm.padEnd(20)} top-1 ${a.top1.toFixed(4)} [${a.top1Ci.lo.toFixed(3)}, ${a.top1Ci.hi.toFixed(3)}]` +
        `  top-3 ${a.top3.toFixed(4)}  mean rank ${a.meanRank.toFixed(2)}\n`,
    )
  }
  process.stdout.write(
    `\nPRIMARY  generated - raw top-1 = ${primaryDelta >= 0 ? '+' : ''}${primaryDelta.toFixed(4)}` +
      ` CI [${primaryCi.lo.toFixed(4)}, ${primaryCi.hi.toFixed(4)}]  ->  ${primary.verdict.toUpperCase()}\n`,
  )
  process.stdout.write(
    `INTERACTION  rho = ${rho.toFixed(4)}  95% [${rhoCi95.lo.toFixed(3)}, ${rhoCi95.hi.toFixed(3)}]` +
      `  97.5% [${rhoCi975.lo.toFixed(3)}, ${rhoCi975.hi.toFixed(3)}]  ->  ${interaction.confirmed ? 'CONFIRMED' : 'not confirmed'}\n`,
  )
  process.stdout.write(
    `ORACLE PREMIUM  ${oraclePremium.delta >= 0 ? '+' : ''}${oraclePremium.delta.toFixed(4)}` +
      ` CI [${oraclePremium.ci95.lo.toFixed(4)}, ${oraclePremium.ci95.hi.toFixed(4)}]\n`,
  )
  process.stdout.write(
    `LEAKAGE  oracle shares a stem with the target on ${leakage.oracleSharesStemWithTarget}/${leakage.total};` +
      ` generated on ${leakage.generatedSharesStemWithTarget}/${leakage.total} (target) and ${leakage.generatedSharesStemWithSource}/${leakage.total} (source)\n\n`,
  )
  for (const b of byBlock) {
    process.stdout.write(
      `  ${b.blockId.padEnd(30)} n=${b.n}  cos(A,B)=${b.meanSurfaceSimilarity.toFixed(3)}` +
        `  raw ${b.top1.rawNN.toFixed(3)} -> gen ${b.top1.generatedDefinition.toFixed(3)} (oracle ${b.top1.oracleDefinition.toFixed(3)})\n`,
    )
  }
  process.stdout.write(`\n${ledger.calls()} embedding calls, ${ledger.total().inputTokens} input tokens\n`)
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`)
  process.exit(1)
})
