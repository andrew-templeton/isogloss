#!/usr/bin/env npx tsx
/**
 * Frontier sweep: the full isogloss pipeline at five operating points
 * (verbatim / conservative / balanced / native / immersive), measured.
 *
 * Every point runs the SAME protocol - plan -> plan-conditioned rephrase ->
 * blinded cross-provider fidelity gate with one revise on dissent - because
 * the frontier adjusts movement, never the gate. What varies is lambda.
 *
 * Measurement per candidate:
 * - fixed-ruler deterministic digest: the output text is re-planned at the
 *   BALANCED point for every candidate, so flagged/collision/non-native
 *   numbers are comparable across the sweep (measuring each output with its
 *   own frontier would move the ruler with the thing being measured)
 * - embedding-space semantic loss vs the source
 * - gate outcome (passed first try / needed revision)
 *
 * Judged comparison: round-robin BT across the five points, pairwise, blind,
 * both orders, on fidelity and legibility separately (never averaged).
 *
 *   ISOGLOSS_PRODUCER=anthropic:<model> \
 *   ISOGLOSS_JUDGES=openai:<model> \
 *   ISOGLOSS_EMBEDDER=openai:<model> \
 *   ANTHROPIC_API_KEY=... OPENAI_API_KEY=... npx tsx bench/run-frontier.ts
 *
 * Results land in bench/results/frontier.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import {
  buildPlan,
  rephrase,
  verifyEquivalence,
  generateStructured,
  openAiLlm,
  anthropicLlm,
  openAiEmbedder,
  semanticLoss,
  usageLedger,
  fitBradleyTerry,
  bootstrapAbilities,
  frontierPresets,
  type FrontierPreset,
  type JsonLlm,
  type Embedder,
  type PairwiseOutcome,
} from '../src/index.js'
import { loadAmbientBaseline, loadPreset, type PresetId } from '../src/node.js'

type Passage = {
  id: string
  domain: string
  audience: PresetId
  text: string
  intendedTakeaway: string
}

const POINTS = ['verbatim', 'conservative', 'balanced', 'native', 'immersive'] as const satisfies readonly FrontierPreset[]
type Point = (typeof POINTS)[number]

/** Bounded-concurrency map; order-preserving. */
const pMap = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
): Promise<R[]> => {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next
      next += 1
      if (i >= items.length) return
      out[i] = await fn(items[i] as T, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

const llmFromSpec = (
  spec: string,
  onUsage: (u: { inputTokens: number; outputTokens: number }) => void,
): JsonLlm => {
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

const PairVerdictSchema = z.object({
  reasoning: z.string(),
  winner: z.enum(['1', '2']),
})

const judgePair = async (
  judge: JsonLlm,
  dimension: 'fidelity' | 'legibility',
  args: { candidate1: string; candidate2: string; intendedTakeaway: string; personaCard: string },
): Promise<'1' | '2'> => {
  const system =
    dimension === 'fidelity'
      ? [
          'You compare two rewrites of the same source. Decide which one better carries the',
          'INTENDED TAKEAWAY: same commitments, same hedges, same quantities, the load-bearing',
          'implication intact. Ignore style entirely; judge only takeaway fidelity.',
        ].join('\n')
      : [
          `You are this reader: ${args.personaCard}`,
          '',
          'Two versions of the same content. Decide which one YOU parse faster and trust more:',
          'vocabulary you own, no terms you would misread, no wall of new ideas. Ignore which is',
          'more technically impressive; judge only how well it lands with you.',
        ].join('\n')
  const user = [
    dimension === 'fidelity' ? `INTENDED TAKEAWAY:\n${args.intendedTakeaway}\n` : '',
    `VERSION 1:\n${args.candidate1}`,
    '',
    `VERSION 2:\n${args.candidate2}`,
  ].join('\n')
  const verdict = await generateStructured(judge, {
    schemaName: 'pair_verdict',
    schema: PairVerdictSchema,
    system,
    user,
  })
  return verdict.winner
}

const main = async (): Promise<void> => {
  const producerSpec = process.env['ISOGLOSS_PRODUCER']
  const judgeSpec = process.env['ISOGLOSS_JUDGES']
  if (producerSpec === undefined || judgeSpec === undefined) {
    throw new Error('set ISOGLOSS_PRODUCER and ISOGLOSS_JUDGES')
  }

  const producerLedger = usageLedger()
  const gateLedger = usageLedger()
  const judgeLedger = usageLedger()
  const judge = llmFromSpec(judgeSpec, judgeLedger.onUsage)
  if (judge.provider === llmFromSpec(producerSpec, () => {}).provider) {
    console.warn('WARNING: judge shares the producer provider; same-family judges share blind spots.')
  }

  const embedderSpec = process.env['ISOGLOSS_EMBEDDER']
  let embedder: Embedder | undefined
  if (embedderSpec !== undefined) {
    const [prov, ...mrest] = embedderSpec.split(':')
    const key = process.env['OPENAI_API_KEY']
    if (prov === 'openai' && key !== undefined) embedder = openAiEmbedder({ apiKey: key, model: mrest.join(':') })
  }

  const corpus = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as {
    passages: Passage[]
  }
  const ambient = await loadAmbientBaseline()

  type Candidate = {
    passageId: string
    point: Point
    lambda: number
    text: string
    gate: { passedFirst: boolean; revised: boolean }
    /** Plan size at generation time (the point's own inclusion rules). */
    planFindings: number
    /** Fixed-ruler digest: output re-planned at BALANCED for comparability. */
    ruler: { flagged: number; collisions: number; nonNativeRate: number; overloadedFolds: number }
    semanticLoss?: number
  }

  // --- Generation: passage x point, full pipeline at each point ---
  const genTasks = corpus.passages.flatMap((passage) => POINTS.map((point) => ({ passage, point })))
  const candidates = await pMap(genTasks, 4, async ({ passage, point }): Promise<Candidate> => {
    const audience = await loadPreset(passage.audience)
    const producer = llmFromSpec(producerSpec, producerLedger.onUsage)
    const gateJudge = llmFromSpec(judgeSpec, gateLedger.onUsage)

    const plan = buildPlan(passage.text, audience, ambient, { frontier: point })
    let text = (
      await rephrase(producer, passage.text, plan, audience, {
        intendedTakeaway: passage.intendedTakeaway,
      })
    ).rephrased
    const firstGate = await verifyEquivalence({
      candidateText: text,
      intendedTakeaway: passage.intendedTakeaway,
      personaCard: audience.personaCard,
      judges: [gateJudge],
    })
    let revised = false
    if (!firstGate.pass) {
      revised = true
      const drift = firstGate.verdicts
        .map((v) => v.drift)
        .filter((d) => d !== undefined && d !== '')
        .join('; ')
      text = (
        await rephrase(producer, passage.text, plan, audience, {
          intendedTakeaway: `${passage.intendedTakeaway}\n\nA blinded reader missed this last time - the drift was: ${drift}. Make the takeaway unmissable without weakening any claim.`,
        })
      ).rephrased
    }

    const rulerPlan = buildPlan(text, audience, ambient, { frontier: 'balanced' })
    const out: Candidate = {
      passageId: passage.id,
      point,
      lambda: frontierPresets[point],
      text,
      gate: { passedFirst: firstGate.pass, revised },
      planFindings: plan.findings.length,
      ruler: {
        flagged: rulerPlan.findings.length,
        collisions: rulerPlan.findings.filter((f) => f.standing === 'collision').length,
        nonNativeRate: rulerPlan.nonNativeRate,
        overloadedFolds: rulerPlan.overloadedFolds,
      },
    }
    if (embedder !== undefined) {
      out.semanticLoss = (await semanticLoss(embedder, passage.text, text)).loss
    }
    console.log(`generated: ${passage.id} @ ${point}${revised ? ' (revised)' : ''}`)
    return out
  })

  // --- Judging: round-robin over points, both orders, both dimensions ---
  const pairs: [Point, Point][] = []
  for (let i = 0; i < POINTS.length; i += 1) {
    for (let j = i + 1; j < POINTS.length; j += 1) {
      pairs.push([POINTS[i] as Point, POINTS[j] as Point])
    }
  }
  type JudgeTask = {
    passage: Passage
    dimension: 'fidelity' | 'legibility'
    first: Point
    second: Point
  }
  const judgeTasks: JudgeTask[] = corpus.passages.flatMap((passage) =>
    (['fidelity', 'legibility'] as const).flatMap((dimension) =>
      pairs.flatMap(([a, b]) =>
        (
          [
            [a, b],
            [b, a],
          ] as [Point, Point][]
        ).map(([first, second]) => ({ passage, dimension, first, second })),
      ),
    ),
  )
  const byKey = new Map(candidates.map((c) => [`${c.passageId}#${c.point}`, c.text]))
  let judged = 0
  const judgments = await pMap(judgeTasks, 8, async (t) => {
    const audience = await loadPreset(t.passage.audience)
    const winnerSlot = await judgePair(judge, t.dimension, {
      candidate1: byKey.get(`${t.passage.id}#${t.first}`) as string,
      candidate2: byKey.get(`${t.passage.id}#${t.second}`) as string,
      intendedTakeaway: t.passage.intendedTakeaway,
      personaCard: audience.personaCard,
    })
    judged += 1
    if (judged % 40 === 0) console.log(`judged: ${judged}/${judgeTasks.length}`)
    return {
      passageId: t.passage.id,
      dimension: t.dimension,
      first: t.first,
      second: t.second,
      winner: winnerSlot === '1' ? t.first : t.second,
    }
  })

  const outcomes: Record<'fidelity' | 'legibility', PairwiseOutcome[]> = { fidelity: [], legibility: [] }
  for (const j of judgments) {
    outcomes[j.dimension as 'fidelity' | 'legibility'].push({
      winner: j.winner,
      loser: j.winner === j.first ? j.second : j.first,
    })
  }
  const fits = Object.fromEntries(
    (['fidelity', 'legibility'] as const).map((dim) => {
      const fit = fitBradleyTerry(outcomes[dim])
      const ci = bootstrapAbilities(outcomes[dim])
      return [
        dim,
        {
          abilities: Object.fromEntries(fit.abilities),
          ci: Object.fromEntries(ci),
          comparisons: fit.comparisons,
        },
      ]
    }),
  )

  const perPoint = Object.fromEntries(
    POINTS.map((p) => {
      const rows = candidates.filter((c) => c.point === p)
      const mean = (f: (c: Candidate) => number): number =>
        rows.reduce((a, c) => a + f(c), 0) / rows.length
      return [
        p,
        {
          lambda: frontierPresets[p],
          planFindings: mean((c) => c.planFindings),
          flagged: mean((c) => c.ruler.flagged),
          collisions: mean((c) => c.ruler.collisions),
          nonNativeRate: mean((c) => c.ruler.nonNativeRate),
          overloadedFolds: mean((c) => c.ruler.overloadedFolds),
          semanticLoss: mean((c) => c.semanticLoss ?? 0),
          gatePassedFirst: rows.filter((c) => c.gate.passedFirst).length,
          gateRevised: rows.filter((c) => c.gate.revised).length,
          n: rows.length,
        },
      ]
    }),
  )

  const out = {
    producer: producerSpec,
    judge: judgeSpec,
    passages: corpus.passages.length,
    points: POINTS.map((p) => ({ name: p, lambda: frontierPresets[p] })),
    bt: fits,
    perPoint,
    usage: {
      producer: { ...producerLedger.total(), calls: producerLedger.calls() },
      gate: { ...gateLedger.total(), calls: gateLedger.calls() },
      judge: { ...judgeLedger.total(), calls: judgeLedger.calls() },
    },
    candidates,
    judgments,
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/frontier.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('\nBT abilities (log scale, zero-centered):')
  for (const dim of ['fidelity', 'legibility'] as const) {
    const f = fits[dim] as { abilities: Record<string, number> }
    console.log(
      `  ${dim}: ${POINTS.map((p) => `${p}=${(f.abilities[p] ?? 0).toFixed(3)}`).join('  ')}`,
    )
  }
  console.log('wrote bench/results/frontier.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
