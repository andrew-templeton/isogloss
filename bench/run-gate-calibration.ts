#!/usr/bin/env npx tsx
/**
 * Fidelity-gate calibration against the frozen drift/faithful corpus
 * (bench/drift-pairs.json - rewrites labeled faithful or drift by a per-passage
 * generator + three adversarial referees, authored blind to any judge and
 * committed BEFORE this script ever ran; see the tree's provenance rule on
 * gate-tuning).
 *
 * Design: the gate's two stages are separable (src/verify/equivalence.ts).
 * Stage 1 (retell) is strictness-independent, so each item is retold ONCE;
 * stage 2 (adjudication) runs once per strictness rubric on the SAME retell,
 * which removes retell variance from the between-rubric comparison.
 *
 * PRE-REGISTERED CRITERIA (written before any scoring ran):
 *   unlock  - some rubric reaches Cohen's kappa >= 0.8 against the labels AND
 *             that rubric's faithful-pass rate lands in [0.6, 0.95] (the
 *             "calibrated band rather than 0%" of the tree's gate).
 *   falsifier - best kappa < 0.5: strictness and accuracy cannot be separated
 *             at any rubric; hot-running is structural.
 *   Between the two: gate unmet, falsifier not fired; reported as such.
 *
 *   ISOGLOSS_JUDGES=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-gate-calibration.ts
 *
 * Results land in bench/results/gate-calibration.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import {
  openAiLlm,
  anthropicLlm,
  retellOnce,
  adjudicateRetell,
  usageLedger,
  type GateStrictness,
  type JsonLlm,
} from '../src/index.js'
import { loadPreset, type PresetId } from '../src/node.js'

type Item = {
  id: string
  passageId: string
  audience: PresetId
  label: 'faithful' | 'drift'
  driftKind: string | null
  rewrite: string
  votes: number
}

const STRICTNESS: readonly GateStrictness[] = ['strict', 'balanced', 'lenient']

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

/** Cohen's kappa for binary pass/fail vs faithful/drift labels. */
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

/** Label-stratified bootstrap CI over items. */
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

  const corpus = JSON.parse(await readFile(new URL('./drift-pairs.json', import.meta.url), 'utf8')) as {
    items: Item[]
  }
  const passages = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as {
    passages: { id: string; intendedTakeaway: string }[]
  }
  const takeawayOf = new Map(passages.passages.map((p) => [p.id, p.intendedTakeaway]))
  const personaOf = new Map<string, string>()
  for (const item of corpus.items) {
    if (!personaOf.has(item.audience)) personaOf.set(item.audience, (await loadPreset(item.audience)).personaCard)
  }

  console.log(`retelling ${corpus.items.length} items once each...`)
  const retells = await pMap(corpus.items, 8, (item) =>
    retellOnce(judge, { candidateText: item.rewrite, personaCard: personaOf.get(item.audience) as string }),
  )

  type Row = Item & { retell: string; verdicts: Record<GateStrictness, { carriesTakeaway: boolean; drift: string }> }
  const rows: Row[] = []
  for (const strictness of STRICTNESS) console.log(`adjudicating under "${strictness}"...`)
  const verdictsByStrictness = await Promise.all(
    STRICTNESS.map((strictness) =>
      pMap(corpus.items, 8, (item, i) => {
        const takeaway = takeawayOf.get(item.passageId)
        if (takeaway === undefined) throw new Error(`no passage ${item.passageId} in bench/corpus.json`)
        return adjudicateRetell(judge, { retell: retells[i] as string, intendedTakeaway: takeaway, strictness })
      }),
    ),
  )
  corpus.items.forEach((item, i) => {
    rows.push({
      ...item,
      retell: retells[i] as string,
      verdicts: Object.fromEntries(STRICTNESS.map((s, si) => [s, verdictsByStrictness[si]?.[i]])) as Row['verdicts'],
    })
  })

  const perStrictness = Object.fromEntries(
    STRICTNESS.map((s) => {
      const pairs = rows.map((r) => ({ predictedPass: r.verdicts[s].carriesTakeaway, faithful: r.label === 'faithful' }))
      const faithfulRows = rows.filter((r) => r.label === 'faithful')
      const driftRows = rows.filter((r) => r.label === 'drift')
      const kinds = [...new Set(driftRows.map((r) => r.driftKind))]
      return [
        s,
        {
          kappa: cohensKappa(pairs),
          kappaCi: kappaCi(pairs, 2000, 0xc0ffee),
          accuracy: pairs.filter((p) => p.predictedPass === p.faithful).length / pairs.length,
          faithfulPassRate: faithfulRows.filter((r) => r.verdicts[s].carriesTakeaway).length / faithfulRows.length,
          driftCatchRate: driftRows.filter((r) => !r.verdicts[s].carriesTakeaway).length / driftRows.length,
          catchByKind: Object.fromEntries(
            kinds.map((k) => {
              const kr = driftRows.filter((r) => r.driftKind === k)
              return [k ?? 'unknown', { n: kr.length, caught: kr.filter((r) => !r.verdicts[s].carriesTakeaway).length }]
            }),
          ),
        },
      ]
    }),
  ) as Record<GateStrictness, { kappa: number; kappaCi: { lo: number; hi: number }; accuracy: number; faithfulPassRate: number; driftCatchRate: number; catchByKind: Record<string, { n: number; caught: number }> }>

  const best = STRICTNESS.reduce((a, b) => (perStrictness[b].kappa > perStrictness[a].kappa ? b : a))
  const preRegistered = {
    unlockCriterion:
      'some rubric reaches Cohen kappa >= 0.8 against the frozen labels AND its faithful-pass rate lands in [0.6, 0.95]',
    falsifierCriterion: 'best kappa < 0.5 - no rubric separates strictness from accuracy',
    bestRubric: best,
    unlockMet:
      perStrictness[best].kappa >= 0.8 &&
      perStrictness[best].faithfulPassRate >= 0.6 &&
      perStrictness[best].faithfulPassRate <= 0.95,
    falsifierFired: perStrictness[best].kappa < 0.5,
  }

  const out = {
    judge: judgeSpec,
    corpus: 'bench/drift-pairs.json (frozen + committed before this run)',
    design:
      'one retell per item (strictness-independent), then one adjudication per rubric on the same retell; labels never shown to the judge',
    items: rows.length,
    labelBalance: {
      faithful: rows.filter((r) => r.label === 'faithful').length,
      drift: rows.filter((r) => r.label === 'drift').length,
    },
    preRegistered,
    perStrictness,
    rows,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/gate-calibration.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('\nper-strictness:', JSON.stringify(perStrictness, null, 2))
  console.log('pre-registered:', JSON.stringify(preRegistered, null, 2))
  console.log('wrote bench/results/gate-calibration.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
