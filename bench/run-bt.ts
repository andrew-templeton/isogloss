#!/usr/bin/env npx tsx
/**
 * Method tournament: the full isogloss pipeline vs direct forward passes.
 *
 * Three contenders, ALL using the same producer model so the comparison
 * isolates scaffolding, never model quality:
 *
 * - `isogloss`        deterministic plan -> plan-conditioned rephrase ->
 *                     blinded cross-provider fidelity gate, one revise on
 *                     dissent (the gate's cost is part of the method's cost)
 * - `direct-advanced` the same audience-model JSON in the context window,
 *                     one forward pass, no measurement, no gate
 * - `direct-basic`    "rewrite this for <audience name>", one forward pass
 *
 * Every candidate is judged pairwise, blind, both orders, on TWO separate
 * dimensions (never traded off): fidelity (which version carries the frozen
 * takeaway better) and legibility (persona judge: which version reads more
 * natively). Bradley-Terry abilities are fitted per dimension; deterministic
 * plan metrics (collisions, non-native rate) are reported per candidate as
 * the free third column. Token usage is accumulated per method.
 *
 *   ISOGLOSS_PRODUCER=anthropic:<model> \
 *   ISOGLOSS_JUDGES=openai:<model> \
 *   ANTHROPIC_API_KEY=... OPENAI_API_KEY=... npx tsx bench/run-bt.ts
 *
 * Results land in bench/results/tournament.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import {
  buildPlan,
  rephrase,
  directRephrase,
  verifyEquivalence,
  generateStructured,
  openAiLlm,
  anthropicLlm,
  usageLedger,
  fitBradleyTerry,
  bootstrapAbilities,
  type JsonLlm,
  type PairwiseOutcome,
} from '../src/index.js'
import { openAiEmbedder, semanticLoss, type Embedder } from '../src/index.js'
import { loadAmbientBaseline, loadPreset, type PresetId } from '../src/node.js'

type Passage = {
  id: string
  domain: string
  audience: PresetId
  text: string
  intendedTakeaway: string
}

const METHODS = ['isogloss', 'direct-advanced', 'direct-basic'] as const
type Method = (typeof METHODS)[number]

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

  const ledgers = {
    'isogloss': usageLedger(),
    'direct-advanced': usageLedger(),
    'direct-basic': usageLedger(),
    judge: usageLedger(),
  }
  const producers: Record<Method, JsonLlm> = {
    'isogloss': llmFromSpec(producerSpec, ledgers['isogloss'].onUsage),
    'direct-advanced': llmFromSpec(producerSpec, ledgers['direct-advanced'].onUsage),
    'direct-basic': llmFromSpec(producerSpec, ledgers['direct-basic'].onUsage),
  }
  const judge = llmFromSpec(judgeSpec, ledgers.judge.onUsage)
  // Optional: embedding-space semantic loss per candidate (source vs rewrite).
  const embedderSpec = process.env['ISOGLOSS_EMBEDDER']
  let embedder: Embedder | undefined
  if (embedderSpec !== undefined) {
    const [prov, ...mrest] = embedderSpec.split(':')
    const key = process.env['OPENAI_API_KEY']
    if (prov === 'openai' && key !== undefined) embedder = openAiEmbedder({ apiKey: key, model: mrest.join(':') })
  }
  if (judge.provider === producers['isogloss'].provider) {
    console.warn('WARNING: judge shares the producer provider; same-family judges share blind spots.')
  }

  const corpus = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as {
    passages: Passage[]
  }
  const ambient = await loadAmbientBaseline()

  type Candidate = {
    passageId: string
    method: Method
    text: string
    gate?: { passedFirst: boolean; revised: boolean }
    planAfter: { flagged: number; collisions: number; nonNativeRate: number; overloadedFolds: number }
    semanticLoss?: number
  }
  const candidates: Candidate[] = []

  for (const passage of corpus.passages) {
    const audience = await loadPreset(passage.audience)
    const digest = (text: string) => {
      const p = buildPlan(text, audience, ambient)
      return {
        flagged: p.findings.length,
        collisions: p.findings.filter((f) => f.standing === 'collision').length,
        nonNativeRate: p.nonNativeRate,
        overloadedFolds: p.overloadedFolds,
      }
    }

    // isogloss pipeline: plan -> rephrase -> fidelity gate -> revise once on dissent
    const plan = buildPlan(passage.text, audience, ambient)
    let pipelineText = (
      await rephrase(producers['isogloss'], passage.text, plan, audience, {
        intendedTakeaway: passage.intendedTakeaway,
      })
    ).rephrased
    const gateJudge = llmFromSpec(judgeSpec, ledgers['isogloss'].onUsage) // gate cost belongs to the method
    const firstGate = await verifyEquivalence({
      candidateText: pipelineText,
      intendedTakeaway: passage.intendedTakeaway,
      personaCard: audience.personaCard,
      judges: [gateJudge],
    })
    let revised = false
    if (!firstGate.pass) {
      revised = true
      const drift = firstGate.verdicts.map((v) => v.drift).filter((d) => d !== undefined && d !== '').join('; ')
      const replan = buildPlan(passage.text, audience, ambient)
      pipelineText = (
        await rephrase(producers['isogloss'], passage.text, replan, audience, {
          intendedTakeaway: `${passage.intendedTakeaway}\n\nA blinded reader missed this last time - the drift was: ${drift}. Make the takeaway unmissable without weakening any claim.`,
        })
      ).rephrased
    }
    candidates.push({
      passageId: passage.id,
      method: 'isogloss',
      text: pipelineText,
      gate: { passedFirst: firstGate.pass, revised },
      planAfter: digest(pipelineText),
    })

    for (const mode of ['advanced', 'basic'] as const) {
      const method: Method = mode === 'advanced' ? 'direct-advanced' : 'direct-basic'
      const result = await directRephrase(producers[method], passage.text, audience, {
        mode,
        intendedTakeaway: passage.intendedTakeaway,
      })
      candidates.push({
        passageId: passage.id,
        method,
        text: result.rephrased,
        planAfter: digest(result.rephrased),
      })
    }
    if (embedder !== undefined) {
      for (const c of candidates.filter((x) => x.passageId === passage.id)) {
        c.semanticLoss = (await semanticLoss(embedder, passage.text, c.text)).loss
      }
    }
    console.log(`generated: ${passage.id}`)
  }

  // Pairwise judging: every method pair, both orders, both dimensions.
  const outcomes: Record<'fidelity' | 'legibility', PairwiseOutcome[]> = { fidelity: [], legibility: [] }
  const judgments: {
    passageId: string
    dimension: string
    first: Method
    second: Method
    winner: Method
  }[] = []
  for (const passage of corpus.passages) {
    const audience = await loadPreset(passage.audience)
    const byMethod = new Map(
      candidates.filter((c) => c.passageId === passage.id).map((c) => [c.method, c.text]),
    )
    const pairs: [Method, Method][] = [
      ['isogloss', 'direct-advanced'],
      ['isogloss', 'direct-basic'],
      ['direct-advanced', 'direct-basic'],
    ]
    for (const dimension of ['fidelity', 'legibility'] as const) {
      for (const [a, b] of pairs) {
        for (const [first, second] of [
          [a, b],
          [b, a],
        ] as [Method, Method][]) {
          const winnerSlot = await judgePair(judge, dimension, {
            candidate1: byMethod.get(first) as string,
            candidate2: byMethod.get(second) as string,
            intendedTakeaway: passage.intendedTakeaway,
            personaCard: audience.personaCard,
          })
          const winner = winnerSlot === '1' ? first : second
          const loser = winnerSlot === '1' ? second : first
          outcomes[dimension].push({ winner, loser })
          judgments.push({ passageId: passage.id, dimension, first, second, winner })
        }
      }
    }
    console.log(`judged: ${passage.id}`)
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

  const planMeans = Object.fromEntries(
    METHODS.map((m) => {
      const rows = candidates.filter((c) => c.method === m)
      const mean = (f: (c: Candidate) => number): number => rows.reduce((a, c) => a + f(c), 0) / rows.length
      return [
        m,
        {
          flagged: mean((c) => c.planAfter.flagged),
          collisions: mean((c) => c.planAfter.collisions),
          nonNativeRate: mean((c) => c.planAfter.nonNativeRate),
          overloadedFolds: mean((c) => c.planAfter.overloadedFolds),
          semanticLoss: mean((c) => c.semanticLoss ?? 0),
        },
      ]
    }),
  )

  const out = {
    producer: producerSpec,
    judge: judgeSpec,
    passages: corpus.passages.length,
    methods: METHODS,
    bt: fits,
    deterministicLegibility: planMeans,
    gate: {
      passedFirst: candidates.filter((c) => c.gate?.passedFirst === true).length,
      revised: candidates.filter((c) => c.gate?.revised === true).length,
    },
    usage: Object.fromEntries(
      Object.entries(ledgers).map(([k, l]) => [k, { ...l.total(), calls: l.calls() }]),
    ),
    candidates,
    judgments,
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/tournament.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('\nBT abilities (log scale, zero-centered):')
  for (const dim of ['fidelity', 'legibility'] as const) {
    const f = fits[dim] as { abilities: Record<string, number> }
    console.log(`  ${dim}: ${Object.entries(f.abilities).map(([m, a]) => `${m}=${a.toFixed(3)}`).join('  ')}`)
  }
  console.log('wrote bench/results/tournament.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
