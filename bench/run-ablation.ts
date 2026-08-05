#!/usr/bin/env npx tsx
/**
 * The gate ablation the adversary review demanded (2026-08-05, finding A1):
 * does the blinded fidelity gate + revise loop buy anything a judge or the
 * deterministic ruler can see, once the PLAN is already in context?
 *
 * Arm under test: `plan-direct` - the exact isogloss rephrase prompt (plan
 * lines, native lexicon, movement directive, frozen takeaway), ONE forward
 * pass, no gate, no revise. Compared blind, both orders, both dimensions,
 * against the tournament's post-gate isogloss candidates (reused verbatim
 * from bench/results/tournament.json so the gated arm is byte-identical to
 * what the tournament measured).
 *
 * Pre-registered demotion criterion (tree/tech-tree.ts, gated-rephrase):
 * if plan-direct matches the pipeline's measured legibility within 20% and
 * is not judged worse on fidelity, gated-rephrase demotes to `shipped`.
 *
 *   ISOGLOSS_PRODUCER=anthropic:<model> ISOGLOSS_JUDGES=openai:<model> \
 *   ISOGLOSS_EMBEDDER=openai:<model> ANTHROPIC_API_KEY=... OPENAI_API_KEY=... \
 *     npx tsx bench/run-ablation.ts
 *
 * Results land in bench/results/ablation.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import {
  buildPlan,
  rephrase,
  generateStructured,
  openAiLlm,
  anthropicLlm,
  openAiEmbedder,
  semanticLoss,
  usageLedger,
  type JsonLlm,
  type Embedder,
} from '../src/index.js'
import { loadAmbientBaseline, loadPreset, type PresetId } from '../src/node.js'

type Passage = {
  id: string
  domain: string
  audience: PresetId
  text: string
  intendedTakeaway: string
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
  const judgeLedger = usageLedger()
  const producer = llmFromSpec(producerSpec, producerLedger.onUsage)
  const judge = llmFromSpec(judgeSpec, judgeLedger.onUsage)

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
  const tournament = JSON.parse(
    await readFile(new URL('./results/tournament.json', import.meta.url), 'utf8'),
  ) as { candidates: { passageId: string; method: string; text: string }[] }
  const gatedByPassage = new Map(
    tournament.candidates.filter((c) => c.method === 'isogloss').map((c) => [c.passageId, c.text]),
  )
  const ambient = await loadAmbientBaseline()

  type Row = {
    passageId: string
    planDirect: { flagged: number; collisions: number; nonNativeRate: number; semanticLoss?: number }
    gated: { flagged: number; collisions: number; nonNativeRate: number; semanticLoss?: number }
    wins: Record<'fidelity' | 'legibility', { planDirect: number; gated: number }>
  }
  const rows: Row[] = []
  const texts: { passageId: string; planDirect: string }[] = []

  for (const passage of corpus.passages) {
    const gatedText = gatedByPassage.get(passage.id)
    if (gatedText === undefined) throw new Error(`no tournament isogloss candidate for ${passage.id}`)
    const audience = await loadPreset(passage.audience)
    const plan = buildPlan(passage.text, audience, ambient)
    const planDirectText = (
      await rephrase(producer, passage.text, plan, audience, {
        intendedTakeaway: passage.intendedTakeaway,
      })
    ).rephrased
    texts.push({ passageId: passage.id, planDirect: planDirectText })

    const digest = (text: string) => {
      const p = buildPlan(text, audience, ambient)
      return {
        flagged: p.findings.length,
        collisions: p.findings.filter((f) => f.standing === 'collision').length,
        nonNativeRate: p.nonNativeRate,
      }
    }
    const row: Row = {
      passageId: passage.id,
      planDirect: digest(planDirectText),
      gated: digest(gatedText),
      wins: { fidelity: { planDirect: 0, gated: 0 }, legibility: { planDirect: 0, gated: 0 } },
    }
    if (embedder !== undefined) {
      row.planDirect.semanticLoss = (await semanticLoss(embedder, passage.text, planDirectText)).loss
      row.gated.semanticLoss = (await semanticLoss(embedder, passage.text, gatedText)).loss
    }

    for (const dimension of ['fidelity', 'legibility'] as const) {
      for (const [first, second] of [
        ['planDirect', 'gated'],
        ['gated', 'planDirect'],
      ] as const) {
        const textOf = (m: 'planDirect' | 'gated'): string => (m === 'planDirect' ? planDirectText : gatedText)
        const slot = await judgePair(judge, dimension, {
          candidate1: textOf(first),
          candidate2: textOf(second),
          intendedTakeaway: passage.intendedTakeaway,
          personaCard: audience.personaCard,
        })
        const winner = slot === '1' ? first : second
        row.wins[dimension][winner] += 1
      }
    }
    rows.push(row)
    console.log(
      `${passage.id}: fid ${row.wins.fidelity.planDirect}-${row.wins.fidelity.gated}  leg ${row.wins.legibility.planDirect}-${row.wins.legibility.gated}  flagged ${row.planDirect.flagged} vs ${row.gated.flagged}`,
    )
  }

  const sum = (f: (r: Row) => number): number => rows.reduce((a, r) => a + f(r), 0)
  const mean = (f: (r: Row) => number): number => sum(f) / rows.length
  const summary = {
    judgedWins: {
      fidelity: { planDirect: sum((r) => r.wins.fidelity.planDirect), gated: sum((r) => r.wins.fidelity.gated) },
      legibility: { planDirect: sum((r) => r.wins.legibility.planDirect), gated: sum((r) => r.wins.legibility.gated) },
    },
    measured: {
      planDirect: {
        flagged: mean((r) => r.planDirect.flagged),
        collisions: mean((r) => r.planDirect.collisions),
        nonNativeRate: mean((r) => r.planDirect.nonNativeRate),
        semanticLoss: mean((r) => r.planDirect.semanticLoss ?? 0),
      },
      gated: {
        flagged: mean((r) => r.gated.flagged),
        collisions: mean((r) => r.gated.collisions),
        nonNativeRate: mean((r) => r.gated.nonNativeRate),
        semanticLoss: mean((r) => r.gated.semanticLoss ?? 0),
      },
    },
  }

  const out = {
    producer: producerSpec,
    judge: judgeSpec,
    design:
      'plan-direct (isogloss rephrase prompt, one pass, no gate/revise) vs the tournament post-gate isogloss candidates, blind pairwise, both orders, both dimensions',
    demotionCriterion:
      'plan-direct within 20% of gated measured legibility AND not judged worse on fidelity -> gated-rephrase demotes to shipped',
    passages: rows.length,
    summary,
    rows,
    texts,
    usage: {
      producer: { ...producerLedger.total(), calls: producerLedger.calls() },
      judge: { ...judgeLedger.total(), calls: judgeLedger.calls() },
    },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(new URL('./results/ablation.json', import.meta.url), JSON.stringify(out, null, 2), 'utf8')
  console.log('\nsummary:', JSON.stringify(summary, null, 2))
  console.log('wrote bench/results/ablation.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
