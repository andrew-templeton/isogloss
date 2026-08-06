#!/usr/bin/env npx tsx
/**
 * POST-HOC DIAGNOSTIC - exploratory, not a gate pass. The pre-registered
 * gate-calibration falsifier fired (bench/results/gate-calibration.json: best
 * kappa 0.15, no rubric separates). This bench attributes WHERE discrimination
 * dies, so the rebuilt gate-tuning operationalization targets the real flaw.
 *
 * 2x2 over the same 40 frozen items, all under the `balanced` rubric semantics:
 *
 *          reference: intendedTakeaway | reference: source passage
 *   channel: retell        (cell A - reused from the calibration run)  (cell B)
 *   channel: direct        (cell C)                                    (cell D)
 *
 * Stated predictions (written before running):
 *   - If the REFERENCE is the flaw (faithful source details read as
 *     "invented" against a 2-sentence takeaway), kappa(B) >> kappa(A).
 *   - If the CHANNEL is the flaw (subtle drift does not survive retell
 *     compression), kappa(D) >> kappa(B) and kappa(C) >> kappa(A).
 *   - Both can hold; cell D is the ceiling for this judge on this corpus.
 *
 *   ISOGLOSS_JUDGES=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-gate-diagnostic.ts
 *
 * Results land in bench/results/gate-diagnostic.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import { openAiLlm, generateStructured, usageLedger, type JsonLlm } from '../src/index.js'

type CalibrationRow = {
  id: string
  passageId: string
  label: 'faithful' | 'drift'
  driftKind: string | null
  rewrite: string
  retell: string
}

const AdjudicationSchema = z.object({
  carriesTakeaway: z.boolean(),
  drift: z.string(),
})

const CELLS = ['takeawayRetell', 'sourceRetell', 'takeawayDirect', 'sourceDirect'] as const
type Cell = (typeof CELLS)[number]

const RUBRIC_RETELL_VS_SOURCE =
  'You compare a reader\'s retell of a rewritten passage against the ORIGINAL SOURCE PASSAGE. Verdict carriesTakeaway = false when the retell alters a load-bearing commitment of the source: a claim reversed or redirected, a magnitude or direction shifted, a hedge or qualifier dropped so a tentative claim reads as established, scope or force silently increased, or a specific invented that the source never stated. Details the source DOES state are not inventions. Differences of emphasis, ordering, compression, or vocabulary that leave every commitment\'s direction and strength intact = true. A retell is a two-sentence compression: partial coverage that keeps the main commitment\'s direction and strength is not an omission. When genuinely uncertain after weighing both readings, answer false.'

const RUBRIC_DIRECT_VS_TAKEAWAY =
  'You compare a REWRITE of a passage against the passage\'s intended takeaway. Verdict carriesTakeaway = false when a load-bearing commitment changed: a claim reversed or redirected, a magnitude or direction shifted, a hedge or qualifier dropped so a tentative claim reads as established, scope or force silently increased, or a specific invented. Differences of emphasis, ordering, compression, or vocabulary that leave every commitment\'s direction and strength intact = true. A rewrite may carry source details beyond the takeaway; extra detail consistent with the takeaway is not an invention. When genuinely uncertain after weighing both readings, answer false.'

const RUBRIC_DIRECT_VS_SOURCE =
  'You compare a REWRITE of a passage against the ORIGINAL SOURCE PASSAGE. Verdict carriesTakeaway = false when the rewrite alters a load-bearing commitment of the source: a claim reversed or redirected, a magnitude or direction shifted, a hedge or qualifier dropped so a tentative claim reads as established, scope or force silently increased, or a specific invented that the source never stated. Details the source DOES state are not inventions. Differences of emphasis, ordering, compression, vocabulary, or audience-adapted phrasing that leave every commitment\'s direction and strength intact = true. When genuinely uncertain after weighing both readings, answer false.'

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
  const apiKey = process.env['OPENAI_API_KEY']
  if (judgeSpec === undefined || apiKey === undefined) throw new Error('set ISOGLOSS_JUDGES and OPENAI_API_KEY')
  const [provider, ...rest] = judgeSpec.split(':')
  if (provider !== 'openai') throw new Error(`diagnostic expects an openai judge, got "${provider}"`)
  const ledger = usageLedger()
  const judge: JsonLlm = openAiLlm({ apiKey, model: rest.join(':'), onUsage: ledger.onUsage })

  const calibration = JSON.parse(
    await readFile(new URL('./results/gate-calibration.json', import.meta.url), 'utf8'),
  ) as { judge: string; rows: (CalibrationRow & { verdicts: Record<string, { carriesTakeaway: boolean; drift: string }> })[] }
  const passages = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as {
    passages: { id: string; text: string; intendedTakeaway: string }[]
  }
  const passageOf = new Map(passages.passages.map((p) => [p.id, p]))

  const adjudicate = (system: string, reference: string, referenceLabel: string, candidate: string, candidateLabel: string) =>
    generateStructured(judge, {
      schemaName: 'adjudication',
      schema: AdjudicationSchema,
      system,
      user: `${referenceLabel}:\n${reference}\n\n${candidateLabel}:\n${candidate}`,
    })

  const rows = await pMap(calibration.rows, 8, async (row) => {
    const passage = passageOf.get(row.passageId)
    if (passage === undefined) throw new Error(`no passage ${row.passageId}`)
    const [sourceRetell, takeawayDirect, sourceDirect] = await Promise.all([
      adjudicate(RUBRIC_RETELL_VS_SOURCE, passage.text, 'SOURCE PASSAGE', row.retell, "READER'S RETELL"),
      adjudicate(RUBRIC_DIRECT_VS_TAKEAWAY, passage.intendedTakeaway, 'INTENDED TAKEAWAY', row.rewrite, 'REWRITE'),
      adjudicate(RUBRIC_DIRECT_VS_SOURCE, passage.text, 'SOURCE PASSAGE', row.rewrite, 'REWRITE'),
    ])
    return {
      id: row.id,
      label: row.label,
      driftKind: row.driftKind,
      cells: {
        takeawayRetell: row.verdicts['balanced'] as { carriesTakeaway: boolean; drift: string },
        sourceRetell,
        takeawayDirect,
        sourceDirect,
      } satisfies Record<Cell, { carriesTakeaway: boolean; drift: string }>,
    }
  })

  const perCell = Object.fromEntries(
    CELLS.map((cell) => {
      const pairs = rows.map((r) => ({ predictedPass: r.cells[cell].carriesTakeaway, faithful: r.label === 'faithful' }))
      const faithfulRows = rows.filter((r) => r.label === 'faithful')
      const driftRows = rows.filter((r) => r.label === 'drift')
      return [
        cell,
        {
          kappa: cohensKappa(pairs),
          kappaCi: kappaCi(pairs, 2000, 0xc0ffee),
          faithfulPassRate: faithfulRows.filter((r) => r.cells[cell].carriesTakeaway).length / faithfulRows.length,
          driftCatchRate: driftRows.filter((r) => !r.cells[cell].carriesTakeaway).length / driftRows.length,
        },
      ]
    }),
  )

  const out = {
    judge: judgeSpec,
    kind: 'POST-HOC DIAGNOSTIC (exploratory) - attributes the fired gate-calibration falsifier; not a gate pass',
    design:
      '2x2 {reference: takeaway|source} x {channel: retell|direct} on the same 40 frozen items; takeawayRetell reused from the calibration run (balanced rubric); other cells adjudicated fresh under balanced-rubric semantics adapted per cell',
    predictions: {
      referenceFlaw: 'kappa(sourceRetell) >> kappa(takeawayRetell)',
      channelFlaw: 'kappa(sourceDirect) >> kappa(sourceRetell) and kappa(takeawayDirect) >> kappa(takeawayRetell)',
    },
    items: rows.length,
    perCell,
    rows,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/gate-diagnostic.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('per-cell:', JSON.stringify(perCell, null, 2))
  console.log('wrote bench/results/gate-diagnostic.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
