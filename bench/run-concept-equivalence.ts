#!/usr/bin/env npx tsx
/**
 * Concept-equivalence accuracy for the concept-manifold gate, against the
 * frozen term-pair corpus (bench/term-pairs.json - authored geometry-blind,
 * committed BEFORE this script ever ran).
 *
 * The manifold's core primitive is nearest-concept-by-cosine (src/manifold/
 * manifold.ts). This bench tests that primitive as a binary equivalence call:
 * positives = the corpus's cross-register concept pairs (termA, termB);
 * negatives = (termA of the adjacent concept, hard negative) - pairs a domain
 * referee explicitly rejected as equivalents.
 *
 * Threshold selection is leakage-free: leave-one-block-out. For each held-out
 * register-pair block, the similarity threshold is chosen to maximize accuracy
 * on the other three blocks only, then applied to the held-out block. Reported
 * accuracy is pooled over the four held-out folds.
 *
 * PRE-REGISTERED CRITERIA (written before any scoring ran):
 *   unlock - pooled leave-one-block-out accuracy >= 0.8 on >= 20 labeled pairs.
 *   The tree falsifier (manifold equivalents are surface synonymy that fails
 *   the fidelity gate downstream) is NOT exercised here; this bench covers the
 *   unlock gate's accuracy clause only, and says so.
 *
 *   ISOGLOSS_EMBEDDER=openai:<model> OPENAI_API_KEY=... npx tsx bench/run-concept-equivalence.ts
 *
 * Results land in bench/results/concept-equivalence.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { openAiEmbedder, usageLedger, type Embedder } from '../src/index.js'
import { cosineSimilarity } from '../src/embeddings/embedder.js'

type Pair = { concept: string; termA: string; termB: string; votes: number }
type HardNegative = { term: string; nearMissForConcept: string; votes: number }
type Block = { id: string; registerA: string; registerB: string; pairs: Pair[]; hardNegativesB: HardNegative[] }

type LabeledPair = { blockId: string; x: string; y: string; equivalent: boolean; similarity: number }

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const accuracyAt = (pairs: readonly LabeledPair[], threshold: number): number =>
  pairs.length === 0 ? 0 : pairs.filter((p) => (p.similarity >= threshold) === p.equivalent).length / pairs.length

/** Best-accuracy threshold on the training pairs: grid over midpoints of sorted similarities. */
const bestThreshold = (training: readonly LabeledPair[]): number => {
  const sims = [...new Set(training.map((p) => p.similarity))].sort((a, b) => a - b)
  const grid = [0, ...sims.slice(0, -1).map((s, i) => (s + (sims[i + 1] as number)) / 2), 1]
  let best = 0.5
  let bestAcc = -1
  for (const t of grid) {
    const acc = accuracyAt(training, t)
    if (acc > bestAcc) {
      bestAcc = acc
      best = t
    }
  }
  return best
}

const auc = (pairs: readonly LabeledPair[]): number => {
  const pos = pairs.filter((p) => p.equivalent).map((p) => p.similarity)
  const neg = pairs.filter((p) => !p.equivalent).map((p) => p.similarity)
  if (pos.length === 0 || neg.length === 0) return 0.5
  let wins = 0
  for (const s of pos) for (const t of neg) wins += s > t ? 1 : s === t ? 0.5 : 0
  return wins / (pos.length * neg.length)
}

/** Stratified (within-block) bootstrap CI over the pooled LOBO accuracy. */
const loboAccuracyCi = (
  byBlock: ReadonlyMap<string, readonly LabeledPair[]>,
  reps: number,
  seed: number,
): { lo: number; hi: number } => {
  const rand = lcg(seed)
  const blockIds = [...byBlock.keys()]
  const stats: number[] = []
  for (let i = 0; i < reps; i++) {
    let correct = 0
    let total = 0
    for (const held of blockIds) {
      const training = blockIds.filter((b) => b !== held).flatMap((b) => [...(byBlock.get(b) as readonly LabeledPair[])])
      const t = bestThreshold(training)
      const heldPairs = byBlock.get(held) as readonly LabeledPair[]
      for (let j = 0; j < heldPairs.length; j++) {
        const p = heldPairs[Math.floor(rand() * heldPairs.length)] as LabeledPair
        correct += (p.similarity >= t) === p.equivalent ? 1 : 0
        total += 1
      }
    }
    stats.push(correct / total)
  }
  stats.sort((a, b) => a - b)
  return { lo: stats[Math.floor(reps * 0.025)] as number, hi: stats[Math.floor(reps * 0.975)] as number }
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

  const byBlock = new Map<string, LabeledPair[]>()
  for (const block of corpus.blocks) {
    // Positives: the labeled cross-register equivalents.
    const positives = block.pairs.map((p) => ({ x: p.termA, y: p.termB, equivalent: true }))
    // Negatives: hard negative paired with the termA of its adjacent concept
    // (round-robin fallback when the concept string does not resolve).
    const negatives = block.hardNegativesB.map((n, i) => {
      const adjacent =
        block.pairs.find((p) => p.concept.toLowerCase() === n.nearMissForConcept.toLowerCase()) ??
        block.pairs.find((p) => p.concept.toLowerCase().includes(n.nearMissForConcept.toLowerCase())) ??
        block.pairs.find((p) => n.nearMissForConcept.toLowerCase().includes(p.concept.toLowerCase())) ??
        (block.pairs[i % block.pairs.length] as Pair)
      return { x: adjacent.termA, y: n.term, equivalent: false }
    })
    const all = [...positives, ...negatives]
    const texts = all.flatMap((p) => [p.x, p.y])
    const vecs = await embedder.embed(texts)
    byBlock.set(
      block.id,
      all.map((p, i) => ({
        blockId: block.id,
        ...p,
        similarity: cosineSimilarity(vecs[2 * i] as number[], vecs[2 * i + 1] as number[]),
      })),
    )
    console.log(`${block.id}: ${positives.length} positives, ${negatives.length} negatives`)
  }

  const blockIds = [...byBlock.keys()]
  const folds = blockIds.map((held) => {
    const training = blockIds.filter((b) => b !== held).flatMap((b) => byBlock.get(b) as LabeledPair[])
    const threshold = bestThreshold(training)
    const heldPairs = byBlock.get(held) as LabeledPair[]
    return { held, threshold, accuracy: accuracyAt(heldPairs, threshold), n: heldPairs.length }
  })
  const allPairs = blockIds.flatMap((b) => byBlock.get(b) as LabeledPair[])
  const totalCorrect = folds.reduce((a, f) => a + f.accuracy * f.n, 0)
  const loboAccuracy = totalCorrect / allPairs.length
  const ci = loboAccuracyCi(byBlock, 2000, 0xc0ffee)

  const preRegistered = {
    unlockCriterion: 'pooled leave-one-block-out accuracy >= 0.8 on >= 20 labeled concept pairs',
    unlockMet: loboAccuracy >= 0.8 && allPairs.length >= 20,
    falsifierNote:
      'the tree falsifier (surface synonymy failing the fidelity gate downstream) is not exercised by this bench',
  }

  const out = {
    embedder: embedderSpec,
    corpus: 'bench/term-pairs.json (frozen + committed before this run)',
    design:
      'binary equivalence via cosine threshold; leave-one-block-out threshold selection (chosen on 3 blocks, applied to the held-out 4th)',
    pairs: allPairs.length,
    balance: {
      positives: allPairs.filter((p) => p.equivalent).length,
      negatives: allPairs.filter((p) => !p.equivalent).length,
    },
    preRegistered,
    loboAccuracy,
    loboAccuracyCi: ci,
    pooledAuc: auc(allPairs),
    folds,
    rows: allPairs,
    usage: { ...ledger.total(), calls: ledger.calls() },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/concept-equivalence.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log(`\nLOBO accuracy: ${loboAccuracy.toFixed(3)} [${ci.lo.toFixed(3)}, ${ci.hi.toFixed(3)}], AUC ${auc(allPairs).toFixed(3)}`)
  console.log('pre-registered:', JSON.stringify(preRegistered, null, 2))
  console.log('wrote bench/results/concept-equivalence.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
