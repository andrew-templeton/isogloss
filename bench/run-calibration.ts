#!/usr/bin/env npx tsx
/**
 * Collision-signature calibration: which embedding-geometry statistic
 * actually separates curated collision terms from register-stable terms?
 *
 * The hypothesis under test (the untrue-analogy signature), with residual
 * pulls r_X(t) = embed("X: t") - embed(t):
 *
 *   collision: r_lawyer(falsified) diverges from r_scientist(falsified)
 *   stable:    r_scientist(load-bearing) parallels r_architect(load-bearing)
 *
 * Statistics compared per probe style:
 *   - crossRegister (zeroth order): dist(embed(A:t), embed(B:t)), raw + z
 *   - didDistance (diff-in-diffs):  dist(r_A, r_B) as directions, raw + z
 *   - firstOrderAsymmetry:          |dist(A:t, t) - dist(B:t, t)|
 *   - firstOrderMax:                max(dist(A:t, t), dist(B:t, t))
 *
 * Positives: terms with documented divergent readings across registers.
 * Negatives: terms that are the same analogical concept on both sides.
 * Anchors (register-stable, disjoint from both sets) normalize per-pair
 * prefix artifacts. AUC per statistic answers "does the geometry
 * understand analogies" quantitatively.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-calibration.ts
 *
 * Results land in bench/results/calibration.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiEmbedder, usageLedger } from '../src/index.js'
import { sweepCollisions, defaultAnchors, type ProbeStyle, type CollisionScore } from '../src/embeddings/collision.js'

type CalibrationItem = {
  term: string
  registerA: string
  registerB: string
  readingA?: string
  readingB?: string
  note?: string
}

type Corpus = {
  calibration: { collisions: CalibrationItem[]; stable: CalibrationItem[] }
}

/** Mann-Whitney AUC: P(random positive scores above random negative). */
const auc = (positives: readonly number[], negatives: readonly number[]): number => {
  let wins = 0
  for (const p of positives) for (const n of negatives) wins += p > n ? 1 : p === n ? 0.5 : 0
  return wins / (positives.length * negatives.length)
}

type Row = CollisionScore & { label: 'collision' | 'stable'; registerA: string; registerB: string }

const STATISTICS = [
  ['crossRegister', (r: Row): number => r.crossRegister],
  ['zCrossRegister', (r: Row): number => r.zCrossRegister],
  ['didDistance', (r: Row): number => r.didDistance],
  ['zDid', (r: Row): number => r.zDid],
  ['firstOrderAsymmetry', (r: Row): number => r.firstOrderAsymmetry],
  ['firstOrderMax', (r: Row): number => Math.max(r.firstOrderA, r.firstOrderB)],
] as const

const main = async (): Promise<void> => {
  const spec = process.env['ISOGLOSS_EMBEDDER']
  const apiKey = process.env['OPENAI_API_KEY']
  if (spec === undefined || apiKey === undefined) {
    throw new Error('set ISOGLOSS_EMBEDDER=openai:<model> and OPENAI_API_KEY')
  }
  const [provider, ...rest] = spec.split(':')
  if (provider !== 'openai') throw new Error('only openai:<model> embedders are wired in this bench')
  const ledger = usageLedger()
  const embedder = openAiEmbedder({ apiKey, model: rest.join(':'), onUsage: ledger.onUsage })

  const corpus = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as Corpus
  const items = [
    ...corpus.calibration.collisions.map((c) => ({ ...c, label: 'collision' as const })),
    ...corpus.calibration.stable.map((c) => ({ ...c, label: 'stable' as const })),
  ]

  // Anchors must be disjoint from the terms being scored, or the normalizer
  // leaks the answer into the score.
  const termSet = new Set(items.map((i) => i.term.toLowerCase()))
  const anchors = defaultAnchors.filter((a) => !termSet.has(a.toLowerCase()))
  if (anchors.length < 3) throw new Error('too few disjoint anchors after filtering')

  // Pass 2 (confound control): the per-item register pairs are class-
  // correlated in the corpus (stable terms share one pair), so a raw
  // cross-register AUC can partially reflect PAIR distance, not term
  // behavior. The matched-pair pass scores every term under the SAME
  // register pair - one sweep, shared anchors - which is the
  // apples-to-apples version of the question.
  const MATCHED_PAIR = { registerA: 'a business executive', registerB: 'a research scientist' }

  const styles: ProbeStyle[] = ['minimal', 'described']
  const byStyle: Record<string, unknown> = {}
  for (const style of styles) {
    const rows: Row[] = []
    for (const item of items) {
      const sweep = await sweepCollisions(embedder, [item.term], {
        registerA: item.registerA,
        registerB: item.registerB,
      }, { style, anchors })
      const s = sweep.scores[0]
      if (s === undefined) throw new Error(`no score for ${item.term}`)
      rows.push({ ...s, label: item.label, registerA: item.registerA, registerB: item.registerB })
      console.log(
        `[${style}] ${item.label.padEnd(9)} ${item.term.padEnd(24)} cross=${s.crossRegister.toFixed(4)} DiD=${s.didDistance.toFixed(4)} zDiD=${s.zDid.toFixed(2)}  (${item.registerA} vs ${item.registerB})`,
      )
    }
    const pos = rows.filter((r) => r.label === 'collision')
    const neg = rows.filter((r) => r.label === 'stable')
    const aucs = Object.fromEntries(
      STATISTICS.map(([name, f]) => [name, auc(pos.map(f), neg.map(f))]),
    )
    // Matched-pair pass: all terms, one pair, one sweep.
    const matched = await sweepCollisions(embedder, items.map((i) => i.term), MATCHED_PAIR, {
      style,
      anchors,
    })
    const matchedRows: Row[] = matched.scores.map((sc, i) => ({
      ...sc,
      label: (items[i] as { label: 'collision' | 'stable' }).label,
      registerA: MATCHED_PAIR.registerA,
      registerB: MATCHED_PAIR.registerB,
    }))
    const mPos = matchedRows.filter((r) => r.label === 'collision')
    const mNeg = matchedRows.filter((r) => r.label === 'stable')
    const matchedAucs = Object.fromEntries(
      STATISTICS.map(([name, f]) => [name, auc(mPos.map(f), mNeg.map(f))]),
    )
    for (const r of matchedRows) {
      console.log(
        `[${style}/matched] ${r.label.padEnd(9)} ${r.term.padEnd(24)} cross=${r.crossRegister.toFixed(4)} DiD=${r.didDistance.toFixed(4)} zDiD=${r.zDid.toFixed(2)}`,
      )
    }
    byStyle[style] = { rows, aucs, matchedPair: MATCHED_PAIR, matchedRows, matchedAucs }
    console.log(
      `[${style}] AUC per-item pairs  ${Object.entries(aucs).map(([k, v]) => `${k}=${(v as number).toFixed(3)}`).join('  ')}`,
    )
    console.log(
      `[${style}] AUC matched pair    ${Object.entries(matchedAucs).map(([k, v]) => `${k}=${(v as number).toFixed(3)}`).join('  ')}\n`,
    )
  }

  const out = {
    embedder: embedder.id,
    anchors,
    styles: byStyle,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/calibration.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('wrote bench/results/calibration.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
