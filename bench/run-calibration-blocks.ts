#!/usr/bin/env npx tsx
/**
 * Matched-block collision calibration at n=64 (4 register pairs x 8 collision
 * + 8 stable terms each; generated and adversarially filtered by 3 refuter
 * passes per block, majority-vote keep - see bench/calibration-blocks.json).
 *
 * Why blocks: the v0.2 per-item corpus was class-correlated with register
 * pair (stable terms shared one pair), so raw AUC partially measured PAIR
 * distance, not term behavior. Here every comparison is within-block - both
 * classes scored under the SAME register pair, same anchors - so the
 * confound is removed by construction, not by a control pass.
 *
 * Primary metric per statistic: within-block pooled AUC (wins over all
 * within-block collision-vs-stable pairs) with a stratified bootstrap CI
 * (resample terms within each block, deterministic LCG). The tech-tree gate
 * for collision-geometry reads directly off this file: CI excludes 0.5 or
 * the signal is dead.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... \
 *     npx tsx bench/run-calibration-blocks.ts
 *
 * Results land in bench/results/calibration-blocks.json (committed).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiEmbedder, usageLedger } from '../src/index.js'
import {
  sweepCollisions,
  defaultAnchors,
  type ProbeStyle,
  type CollisionScore,
} from '../src/embeddings/collision.js'

type BlockTerm = { term: string; rationale?: string; votes?: number }
type Block = {
  id: string
  registerA: string
  registerB: string
  collisions: BlockTerm[]
  stable: BlockTerm[]
}

type Row = CollisionScore & { label: 'collision' | 'stable'; blockId: string }

const STATISTICS = [
  ['crossRegister', (r: Row): number => r.crossRegister],
  ['zCrossRegister', (r: Row): number => r.zCrossRegister],
  ['didDistance', (r: Row): number => r.didDistance],
  ['zDid', (r: Row): number => r.zDid],
  ['firstOrderAsymmetry', (r: Row): number => r.firstOrderAsymmetry],
  ['firstOrderMax', (r: Row): number => Math.max(r.firstOrderA, r.firstOrderB)],
] as const

/** Mann-Whitney AUC over the given positives/negatives. */
const auc = (positives: readonly number[], negatives: readonly number[]): number => {
  let wins = 0
  for (const p of positives) for (const n of negatives) wins += p > n ? 1 : p === n ? 0.5 : 0
  return wins / (positives.length * negatives.length)
}

/** Within-block pooled AUC: only same-block pos-vs-neg pairs count. */
const pooledWithinBlockAuc = (rows: readonly Row[], f: (r: Row) => number): number => {
  let wins = 0
  let pairs = 0
  const blocks = new Set(rows.map((r) => r.blockId))
  for (const b of blocks) {
    const pos = rows.filter((r) => r.blockId === b && r.label === 'collision').map(f)
    const neg = rows.filter((r) => r.blockId === b && r.label === 'stable').map(f)
    for (const p of pos) for (const n of neg) {
      wins += p > n ? 1 : p === n ? 0.5 : 0
      pairs += 1
    }
  }
  return pairs === 0 ? 0.5 : wins / pairs
}

/** Deterministic LCG so the bootstrap is reproducible without Math.random. */
const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Stratified bootstrap: resample terms with replacement within each block. */
const bootstrapCi = (
  rows: readonly Row[],
  f: (r: Row) => number,
  reps: number,
  seed: number,
): { lo: number; hi: number } => {
  const rand = lcg(seed)
  const blocks = [...new Set(rows.map((r) => r.blockId))]
  const strata = blocks.map((b) => ({
    pos: rows.filter((r) => r.blockId === b && r.label === 'collision'),
    neg: rows.filter((r) => r.blockId === b && r.label === 'stable'),
  }))
  const stats: number[] = []
  for (let rep = 0; rep < reps; rep += 1) {
    const sample: Row[] = []
    for (const { pos, neg } of strata) {
      for (let i = 0; i < pos.length; i += 1) sample.push(pos[Math.floor(rand() * pos.length)] as Row)
      for (let i = 0; i < neg.length; i += 1) sample.push(neg[Math.floor(rand() * neg.length)] as Row)
    }
    stats.push(pooledWithinBlockAuc(sample, f))
  }
  stats.sort((a, b) => a - b)
  return {
    lo: stats[Math.floor(reps * 0.025)] as number,
    hi: stats[Math.min(reps - 1, Math.floor(reps * 0.975))] as number,
  }
}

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

  const { blocks } = JSON.parse(
    await readFile(new URL('./calibration-blocks.json', import.meta.url), 'utf8'),
  ) as { blocks: Block[] }

  // Anchors must be disjoint from every scored term in every block, or the
  // per-pair normalizer leaks the answer into the z-scores.
  const allTerms = new Set(
    blocks.flatMap((b) => [...b.collisions, ...b.stable].map((t) => t.term.toLowerCase())),
  )
  const anchors = defaultAnchors.filter((a) => !allTerms.has(a.toLowerCase()))
  if (anchors.length < 3) throw new Error('too few disjoint anchors after filtering')

  const styles: ProbeStyle[] = ['minimal', 'described']
  const byStyle: Record<string, unknown> = {}
  for (const style of styles) {
    const rows: Row[] = []
    const perBlock: Record<string, Record<string, number>> = {}
    for (const block of blocks) {
      const terms = [
        ...block.collisions.map((t) => ({ term: t.term, label: 'collision' as const })),
        ...block.stable.map((t) => ({ term: t.term, label: 'stable' as const })),
      ]
      const sweep = await sweepCollisions(
        embedder,
        terms.map((t) => t.term),
        { registerA: block.registerA, registerB: block.registerB },
        { style, anchors },
      )
      const blockRows: Row[] = sweep.scores.map((s, i) => ({
        ...s,
        label: (terms[i] as { label: 'collision' | 'stable' }).label,
        blockId: block.id,
      }))
      rows.push(...blockRows)
      const pos = blockRows.filter((r) => r.label === 'collision')
      const neg = blockRows.filter((r) => r.label === 'stable')
      perBlock[block.id] = Object.fromEntries(
        STATISTICS.map(([name, f]) => [name, auc(pos.map(f), neg.map(f))]),
      )
      console.log(
        `[${style}] ${block.id}: ${Object.entries(perBlock[block.id] ?? {})
          .map(([k, v]) => `${k}=${v.toFixed(3)}`)
          .join('  ')}`,
      )
    }

    const pooled = Object.fromEntries(
      STATISTICS.map(([name, f], i) => {
        const point = pooledWithinBlockAuc(rows, f)
        const ci = bootstrapCi(rows, f, 2000, 0xc0ffee + i)
        return [name, { auc: point, ci, excludesChance: ci.lo > 0.5 || ci.hi < 0.5 }]
      }),
    )
    console.log(
      `[${style}] POOLED (n=${rows.length}): ${Object.entries(pooled)
        .map(([k, v]) => {
          const p = v as { auc: number; ci: { lo: number; hi: number }; excludesChance: boolean }
          return `${k}=${p.auc.toFixed(3)} [${p.ci.lo.toFixed(3)},${p.ci.hi.toFixed(3)}]${p.excludesChance ? '*' : ''}`
        })
        .join('  ')}\n`,
    )
    byStyle[style] = { rows, perBlock, pooled }
  }

  const out = {
    embedder: embedder.id,
    design: 'matched-block: both classes scored under the same register pair within each block',
    blocks: blocks.map((b) => ({
      id: b.id,
      registerA: b.registerA,
      registerB: b.registerB,
      nCollisions: b.collisions.length,
      nStable: b.stable.length,
    })),
    n: blocks.reduce((a, b) => a + b.collisions.length + b.stable.length, 0),
    anchors,
    bootstrap: { reps: 2000, method: 'stratified within-block, deterministic LCG', ci: 0.95 },
    styles: byStyle,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(
    new URL('./results/calibration-blocks.json', import.meta.url),
    JSON.stringify(out, null, 2),
    'utf8',
  )
  console.log('wrote bench/results/calibration-blocks.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
