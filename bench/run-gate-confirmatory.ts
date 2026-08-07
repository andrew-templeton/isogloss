/**
 * Gate rebuild CONFIRMATORY run: source-direct adjudication on a FRESH
 * frozen corpus.
 *
 * Why this bench exists: the v0.4 calibration falsifier fired (no
 * retell-channel rubric reached kappa 0.5 against labeled drift;
 * results/gate-calibration.json), and the post-hoc 2x2 diagnostic found
 * direct-against-source adjudication reaches kappa 0.75 [0.55, 0.95] on the
 * same items (results/gate-diagnostic.json). The diagnostic was exploratory
 * on a spent corpus, so it confirms nothing. This bench is the confirmatory
 * test: the EXACT shipped function (`adjudicateAgainstSource`, rubric
 * verbatim from the diagnostic's winning cell) on a corpus that was
 * generated fresh (disjoint domains), authored by Claude-family agents blind
 * to the judge, attacked by three referee lenses, and frozen + committed
 * BEFORE this run.
 *
 * PRE-REGISTERED (committed with the frozen corpus, before any scoring):
 * - UNLOCK:    kappa >= 0.8 against the frozen labels AND faithful-pass rate
 *              in [0.6, 0.95]. On unlock, gate-tuning advances to `measured`
 *              and source-direct becomes the default `verifyEquivalence`
 *              path (a separate code change, made only after this passes).
 * - FALSIFIER: kappa < 0.5. If it fires, the diagnostic result was
 *              corpus-specific; the node's rebuild design is dead and the
 *              gate needs a structurally different mechanism (e.g.
 *              claim-decomposition checks), recorded in the node.
 * - Neither: kappa in [0.5, 0.8) is a live-but-unconfirmed result; the node
 *   stays `building` and the next iteration must state what changes.
 *
 * Corpus: ISOGLOSS_CORPUS env (default bench/drift-pairs-v2.json; each corpus
 * is self-contained: passages + items). The v2 run landed in the pre-registered
 * middle branch (kappa 0.60 [0.43, 0.77]) and a mechanical label audit proved
 * faithful-class label noise, so v2 is SPENT; the v3 corpus regenerates with a
 * mechanical commitment-differ referee. Criteria below are UNCHANGED for the
 * v3 run per the middle-branch rule (stated 2026-08-06 before v3 generation).
 * Results land at results/gate-confirmatory[-vN].json, derived from the
 * corpus filename.
 * Judge: ISOGLOSS_JUDGES env (cross-provider from the corpus authors).
 * Stats: Cohen's kappa, label-stratified bootstrap 95% CI (LCG 0xc0ffee,
 * 2000 reps), per-kind catch rates.
 *
 * Run: OPENAI_API_KEY=... ISOGLOSS_JUDGES=openai:<model> [ISOGLOSS_CORPUS=bench/drift-pairs-v3.json] npx tsx bench/run-gate-confirmatory.ts
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiLlm, anthropicLlm, adjudicateAgainstSource, usageLedger, type JsonLlm } from '../src/index.js'

type Passage = { id: string; audience: string; source: string; intendedTakeaway: string }
type Item = {
  id: string
  passageId: string
  audience: string
  label: 'faithful' | 'drift'
  driftKind: string | null
  rewrite: string
}

const llmFromSpec = (spec: string, onUsage: (u: { inputTokens: number; outputTokens: number }) => void): JsonLlm => {
  const [provider, ...rest] = spec.split(':')
  const model = rest.join(':')
  if (provider === 'openai') {
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined) throw new Error('OPENAI_API_KEY not set')
    return openAiLlm({ apiKey, model, onUsage })
  }
  if (provider === 'anthropic') {
    const apiKey = process.env['ANTHROPIC_API_KEY']
    if (apiKey === undefined) throw new Error('ANTHROPIC_API_KEY not set')
    return anthropicLlm({ apiKey, model, onUsage })
  }
  throw new Error(`unknown provider in "${spec}"`)
}

const pMap = async <T, R>(items: readonly T[], limit: number, f: (item: T, i: number) => Promise<R>): Promise<R[]> => {
  const out: R[] = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await f(items[i] as T, i)
    }
  })
  await Promise.all(workers)
  return out
}

const cohensKappa = (pairs: readonly { predictedPass: boolean; faithful: boolean }[]): number => {
  const n = pairs.length
  if (n === 0) return 0
  const po = pairs.filter((p) => p.predictedPass === p.faithful).length / n
  const pPass = pairs.filter((p) => p.predictedPass).length / n
  const pFaithful = pairs.filter((p) => p.faithful).length / n
  const pe = pPass * pFaithful + (1 - pPass) * (1 - pFaithful)
  return pe === 1 ? 0 : (po - pe) / (1 - pe)
}

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const kappaCi = (
  pairs: readonly { predictedPass: boolean; faithful: boolean }[],
  reps: number,
  seed: number,
): { lo: number; hi: number } => {
  const faithful = pairs.filter((p) => p.faithful)
  const drift = pairs.filter((p) => !p.faithful)
  const rand = lcg(seed)
  const stats: number[] = []
  for (let i = 0; i < reps; i++) {
    const sample = [
      ...faithful.map(() => faithful[Math.floor(rand() * faithful.length)] as (typeof pairs)[number]),
      ...drift.map(() => drift[Math.floor(rand() * drift.length)] as (typeof pairs)[number]),
    ]
    stats.push(cohensKappa(sample))
  }
  stats.sort((a, b) => a - b)
  return { lo: stats[Math.floor(reps * 0.025)] as number, hi: stats[Math.floor(reps * 0.975)] as number }
}

const main = async (): Promise<void> => {
  const judgeSpec = process.env['ISOGLOSS_JUDGES']
  if (judgeSpec === undefined) throw new Error('set ISOGLOSS_JUDGES')
  const ledger = usageLedger()
  const judge = llmFromSpec(judgeSpec, ledger.onUsage)

  const corpusFile = process.env['ISOGLOSS_CORPUS']?.replace(/^bench\//, '') ?? 'drift-pairs-v2.json'
  const versionSuffix = /-(v\d+)\.json$/.exec(corpusFile)?.[1]
  const resultsName = versionSuffix === undefined || versionSuffix === 'v2'
    ? 'gate-confirmatory.json'
    : `gate-confirmatory-${versionSuffix}.json`
  const corpus = JSON.parse(await readFile(new URL(`./${corpusFile}`, import.meta.url), 'utf8')) as {
    passages: Passage[]
    items: Item[]
  }
  const passageOf = new Map(corpus.passages.map((p) => [p.id, p]))

  const rows = await pMap(corpus.items, 8, async (item) => {
    const passage = passageOf.get(item.passageId)
    if (passage === undefined) throw new Error(`no passage ${item.passageId} in drift-pairs-v2.json`)
    const verdict = await adjudicateAgainstSource(judge, { candidateText: item.rewrite, sourceText: passage.source })
    return { id: item.id, label: item.label, driftKind: item.driftKind, verdict }
  })

  const pairs = rows.map((r) => ({ predictedPass: r.verdict.carriesTakeaway, faithful: r.label === 'faithful' }))
  const kappa = cohensKappa(pairs)
  const ci = kappaCi(pairs, 2000, 0xc0ffee)
  const faithfulRows = rows.filter((r) => r.label === 'faithful')
  const driftRows = rows.filter((r) => r.label === 'drift')
  const faithfulPassRate = faithfulRows.filter((r) => r.verdict.carriesTakeaway).length / Math.max(1, faithfulRows.length)
  const driftCatchRate = driftRows.filter((r) => !r.verdict.carriesTakeaway).length / Math.max(1, driftRows.length)

  const catchByKind: Record<string, { n: number; caught: number }> = {}
  for (const r of driftRows) {
    const kind = r.driftKind ?? 'unknown'
    const entry = (catchByKind[kind] ??= { n: 0, caught: 0 })
    entry.n += 1
    if (!r.verdict.carriesTakeaway) entry.caught += 1
  }

  const unlockMet = kappa >= 0.8 && faithfulPassRate >= 0.6 && faithfulPassRate <= 0.95
  const falsifierFired = kappa < 0.5

  const out = {
    judge: judgeSpec,
    corpus: `bench/${corpusFile} (fresh domains, frozen + committed before this run)`,
    design:
      'confirmatory run of the shipped adjudicateAgainstSource (rubric verbatim from the diagnostic sourceDirect cell) - one direct adjudication per item, candidate vs full source, no retell stage',
    items: rows.length,
    labelBalance: { faithful: faithfulRows.length, drift: driftRows.length },
    preRegistered: {
      unlockCriterion: 'kappa >= 0.8 against the frozen labels AND faithful-pass rate in [0.6, 0.95]',
      falsifierCriterion: 'kappa < 0.5 - the diagnostic result was corpus-specific; the rebuild design is dead',
      unlockMet,
      falsifierFired,
    },
    kappa,
    kappaCi: ci,
    accuracy: pairs.filter((p) => p.predictedPass === p.faithful).length / Math.max(1, pairs.length),
    faithfulPassRate,
    driftCatchRate,
    catchByKind,
    usage: { ...ledger.total(), calls: ledger.calls() },
    rows,
  }

  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL(`./results/${resultsName}`, import.meta.url), JSON.stringify(out, null, 1))
  console.log(
    JSON.stringify(
      { kappa, ci, faithfulPassRate, driftCatchRate, unlockMet, falsifierFired, items: rows.length },
      null,
      2,
    ),
  )
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
