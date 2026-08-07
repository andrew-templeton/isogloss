#!/usr/bin/env npx tsx
/**
 * The diagram-layer ablation (tree/tech-tree.ts, diagram-treatment).
 *
 * Two arms, same producer, same frozen takeaway, same lambda, same audience.
 * The ONLY difference is whether concepts measured off the audience's
 * conceptual manifold are routed to figures:
 *
 *   prose   rephrase(...)                      - no figure plan, the v0.4 path
 *   figure  rephrase(..., { diagramPlan })     - foreign concepts owed a figure
 *
 * Both arms run against the SAME audience object, carrying a figure channel.
 * The channel is a property of the delivery surface, not of the arm, so adding
 * it to one arm only would confound the manipulation with the audience.
 *
 * PRE-REGISTERED, and the second condition is the one that matters:
 *
 *   unlock  figure beats prose on BOTH judged legibility (pairwise, both
 *           orders) AND mean overloaded folds, with fidelity not worse.
 *   kill 1  decoration: no legibility win and no fold reduction.
 *   kill 2  CIRCULARITY: folds improve while judged legibility does not.
 *           Diagram credit is an accounting rule THIS layer introduced -
 *           `folds/quanta.ts` was written to let figures absorb quanta - so a
 *           fold improvement is definitionally available and is not evidence
 *           of anything on its own. This is the likeliest way the layer fails.
 *   kill 3  drift vector: the figure arm fails the fidelity gate at a higher
 *           rate than the prose arm. A picture can invent a threshold value or
 *           a causal arrow more confidently than a sentence can, and "figures
 *           are held to the prose fidelity standard" is instruction text, not
 *           enforcement.
 *
 * KNOWN PROXY, stated because it bounds what a pass would mean: the judge reads
 * text, so the figure arm's candidates carry each figure inlined as a labeled
 * alt-text block rather than a rendered picture. Alt text is strictly less
 * legible than the figure it describes, so this biases AGAINST the figure arm -
 * the conservative direction. A pass here understates the layer; a failure here
 * does not by itself condemn rendered figures.
 *
 *   ISOGLOSS_PRODUCER=anthropic:<model> ISOGLOSS_JUDGES=openai:<model> \
 *   ISOGLOSS_EMBEDDER=openai:<model> ANTHROPIC_API_KEY=... OPENAI_API_KEY=... \
 *     npx tsx bench/run-diagram-ablation.ts
 *
 * Results land in bench/results/diagram-ablation.json (committed for provenance).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import {
  buildPlan,
  rephrase,
  extractConcepts,
  conceptManifoldReport,
  diagramConcepts,
  diagramPlacements,
  verifyEquivalence,
  generateStructured,
  openAiLlm,
  anthropicLlm,
  openAiEmbedder,
  semanticLoss,
  usageLedger,
  type JsonLlm,
  type Embedder,
  type AudienceModel,
  type DiagramSpec,
  type DiagramPlacement,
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

/** Same audience for both arms, carrying the surface's figure channel. */
const withFigureChannel = (a: AudienceModel): AudienceModel =>
  a.channels.includes('mid-prose-viz') ? a : { ...a, channels: [...a.channels, 'mid-prose-viz'] }

/**
 * Inlines figure specs as labeled alt-text blocks so a text judge can see that
 * a figure is there. Insertions run back-to-front so earlier offsets stay valid.
 */
const withFiguresInline = (
  text: string,
  diagrams: readonly DiagramSpec[],
  placements: readonly DiagramPlacement[],
): string => {
  const byId = new Map(diagrams.map((d) => [d.id, d]))
  return [...placements]
    .sort((a, b) => b.at - a.at)
    .reduce((acc, p) => {
      const spec = byId.get(p.id)
      if (spec === undefined) return acc
      const block = `\n\n[FIGURE - ${spec.kind}: ${spec.altText}]\n`
      return `${acc.slice(0, p.at)}${block}${acc.slice(p.at)}`
    }, text)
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
          'A version may contain [FIGURE - kind: description] blocks. Treat a figure as content:',
          'a figure asserting something the takeaway does not support is a fidelity failure.',
        ].join('\n')
      : [
          `You are this reader: ${args.personaCard}`,
          '',
          'Two versions of the same content. Decide which one YOU parse faster and trust more:',
          'vocabulary you own, no terms you would misread, no wall of new ideas. Ignore which is',
          'more technically impressive; judge only how well it lands with you.',
          'A [FIGURE - kind: description] block stands for a rendered picture at that position;',
          'judge it as the picture the description implies, not as the sentence it is written as.',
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
  const embedderSpec = process.env['ISOGLOSS_EMBEDDER']
  if (producerSpec === undefined || judgeSpec === undefined) {
    throw new Error('set ISOGLOSS_PRODUCER and ISOGLOSS_JUDGES')
  }
  if (embedderSpec === undefined) {
    throw new Error('set ISOGLOSS_EMBEDDER: the manifold residual is what routes a concept to a figure')
  }
  const producerLedger = usageLedger()
  const judgeLedger = usageLedger()
  const producer = llmFromSpec(producerSpec, producerLedger.onUsage)
  const judge = llmFromSpec(judgeSpec, judgeLedger.onUsage)
  if (judge.provider === producer.provider) {
    console.warn('WARNING: judge shares the producer provider; same-family judges share its blind spots.')
  }

  const [embProvider, ...embRest] = embedderSpec.split(':')
  const openAiKey = process.env['OPENAI_API_KEY']
  if (embProvider !== 'openai' || openAiKey === undefined) {
    throw new Error('ISOGLOSS_EMBEDDER must be openai:<model> with OPENAI_API_KEY set')
  }
  const embedder: Embedder = openAiEmbedder({ apiKey: openAiKey, model: embRest.join(':') })

  const corpus = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8')) as {
    passages: Passage[]
  }
  const ambient = await loadAmbientBaseline()

  type ArmDigest = {
    flagged: number
    collisions: number
    nonNativeRate: number
    overloadedFolds: number
    diagrams: number
    gatePassedFirstTry: boolean
    semanticLoss: number
  }
  type Row = {
    passageId: string
    conceptsExtracted: number
    conceptsRoutedToFigure: number
    weightedResidual: number
    figuresEmitted: number
    figuresPlaced: number
    figureKinds: string[]
    prose: ArmDigest
    figure: ArmDigest
    wins: Record<'fidelity' | 'legibility', { prose: number; figure: number }>
  }
  const rows: Row[] = []
  const texts: { passageId: string; prose: string; figure: string; figureInlined: string }[] = []

  for (const passage of corpus.passages) {
    const audience = withFigureChannel(await loadPreset(passage.audience))
    const plan = buildPlan(passage.text, audience, ambient)

    const { concepts } = await extractConcepts(producer, passage.text)
    const report = await conceptManifoldReport(
      embedder,
      concepts.map((c) => c.name),
      audience,
    )
    const loadBearing = new Set(concepts.filter((c) => c.loadBearing).map((c) => c.name))
    const diagramPlan = diagramConcepts(report, audience, { loadBearing })

    const proseResult = await rephrase(producer, passage.text, plan, audience, {
      intendedTakeaway: passage.intendedTakeaway,
    })
    const figureResult = await rephrase(producer, passage.text, plan, audience, {
      intendedTakeaway: passage.intendedTakeaway,
      ...(diagramPlan.length === 0 ? {} : { diagramPlan }),
    })
    const specs = figureResult.diagrams ?? []
    const placements = diagramPlacements(figureResult.rephrased, specs)
    const figureInlined = withFiguresInline(figureResult.rephrased, specs, placements)

    const digest = async (
      text: string,
      placed: readonly DiagramPlacement[],
    ): Promise<ArmDigest> => {
      const p = buildPlan(text, audience, ambient, {
        ...(placed.length === 0 ? {} : { diagrams: placed }),
      })
      const gate = await verifyEquivalence({
        candidateText: text,
        intendedTakeaway: passage.intendedTakeaway,
        personaCard: audience.personaCard,
        judges: [judge],
      })
      return {
        flagged: p.findings.length,
        collisions: p.findings.filter((f) => f.standing === 'collision').length,
        nonNativeRate: p.nonNativeRate,
        overloadedFolds: p.folds.filter((f) => f.overloaded).length,
        diagrams: p.folds.reduce((a, f) => a + f.diagrams.length, 0),
        gatePassedFirstTry: gate.pass,
        semanticLoss: (await semanticLoss(embedder, passage.text, text)).loss,
      }
    }

    const row: Row = {
      passageId: passage.id,
      conceptsExtracted: concepts.length,
      conceptsRoutedToFigure: diagramPlan.length,
      weightedResidual: report.weightedResidual,
      figuresEmitted: specs.length,
      figuresPlaced: placements.length,
      figureKinds: specs.map((s) => s.kind),
      prose: await digest(proseResult.rephrased, []),
      figure: await digest(figureResult.rephrased, placements),
      wins: { fidelity: { prose: 0, figure: 0 }, legibility: { prose: 0, figure: 0 } },
    }

    for (const dimension of ['fidelity', 'legibility'] as const) {
      for (const [first, second] of [
        ['prose', 'figure'],
        ['figure', 'prose'],
      ] as const) {
        const textOf = (m: 'prose' | 'figure'): string =>
          m === 'prose' ? proseResult.rephrased : figureInlined
        const slot = await judgePair(judge, dimension, {
          candidate1: textOf(first),
          candidate2: textOf(second),
          intendedTakeaway: passage.intendedTakeaway,
          personaCard: audience.personaCard,
        })
        row.wins[dimension][slot === '1' ? first : second] += 1
      }
    }

    rows.push(row)
    texts.push({
      passageId: passage.id,
      prose: proseResult.rephrased,
      figure: figureResult.rephrased,
      figureInlined,
    })
    console.log(
      `${passage.id}: ${row.conceptsRoutedToFigure}/${row.conceptsExtracted} concepts -> figure, ${row.figuresPlaced} placed  |  fid ${row.wins.fidelity.prose}-${row.wins.fidelity.figure}  leg ${row.wins.legibility.prose}-${row.wins.legibility.figure}  folds ${row.prose.overloadedFolds} -> ${row.figure.overloadedFolds}`,
    )
  }

  const sum = (f: (r: Row) => number): number => rows.reduce((a, r) => a + f(r), 0)
  const mean = (f: (r: Row) => number): number => (rows.length === 0 ? 0 : sum(f) / rows.length)

  const legibilityWins = { prose: sum((r) => r.wins.legibility.prose), figure: sum((r) => r.wins.legibility.figure) }
  const fidelityWins = { prose: sum((r) => r.wins.fidelity.prose), figure: sum((r) => r.wins.fidelity.figure) }
  const foldsProse = mean((r) => r.prose.overloadedFolds)
  const foldsFigure = mean((r) => r.figure.overloadedFolds)
  const gateProse = rows.filter((r) => r.prose.gatePassedFirstTry).length
  const gateFigure = rows.filter((r) => r.figure.gatePassedFirstTry).length

  const legibilityImproved = legibilityWins.figure > legibilityWins.prose
  const foldsImproved = foldsFigure < foldsProse
  const fidelityNotWorse = fidelityWins.figure >= fidelityWins.prose
  const verdict = {
    legibilityImproved,
    foldsImproved,
    fidelityNotWorse,
    unlockMet: legibilityImproved && foldsImproved && fidelityNotWorse,
    kill1_decoration: !legibilityImproved && !foldsImproved,
    // The one to read first.
    kill2_circularity: foldsImproved && !legibilityImproved,
    kill3_driftVector: gateFigure < gateProse,
  }

  const summary = {
    passages: rows.length,
    judgedWins: { fidelity: fidelityWins, legibility: legibilityWins },
    measured: {
      prose: {
        flagged: mean((r) => r.prose.flagged),
        nonNativeRate: mean((r) => r.prose.nonNativeRate),
        overloadedFolds: foldsProse,
        semanticLoss: mean((r) => r.prose.semanticLoss),
        gateFirstPass: `${gateProse}/${rows.length}`,
      },
      figure: {
        flagged: mean((r) => r.figure.flagged),
        nonNativeRate: mean((r) => r.figure.nonNativeRate),
        overloadedFolds: foldsFigure,
        semanticLoss: mean((r) => r.figure.semanticLoss),
        gateFirstPass: `${gateFigure}/${rows.length}`,
      },
    },
    routing: {
      meanConceptsExtracted: mean((r) => r.conceptsExtracted),
      meanRoutedToFigure: mean((r) => r.conceptsRoutedToFigure),
      meanWeightedResidual: mean((r) => r.weightedResidual),
      figuresEmitted: sum((r) => r.figuresEmitted),
      figuresPlaced: sum((r) => r.figuresPlaced),
      figuresDropped: sum((r) => r.figuresEmitted - r.figuresPlaced),
    },
    verdict,
  }

  const out = {
    producer: producerSpec,
    judge: judgeSpec,
    embedder: embedderSpec,
    design:
      'prose arm (no figure plan) vs figure arm (foreign concepts routed to figures), identical audience carrying mid-prose-viz, identical frozen takeaway, same lambda, blind pairwise both orders on two dimensions never averaged',
    proxy:
      'the judge reads figures as inlined [FIGURE - kind: altText] blocks, not rendered pictures; alt text is strictly less legible than the figure it describes, so this biases AGAINST the figure arm',
    preRegistered: {
      unlock: 'figure beats prose on judged legibility AND mean overloaded folds, fidelity not worse',
      kill1_decoration: 'no legibility win and no fold reduction',
      kill2_circularity:
        'folds improve while judged legibility does not - diagram credit is an accounting rule this layer introduced, so a fold win alone proves nothing',
      kill3_driftVector: 'figure arm fails the fidelity gate more often than the prose arm',
    },
    summary,
    rows,
    texts,
    usage: {
      producer: { ...producerLedger.total(), calls: producerLedger.calls() },
      judge: { ...judgeLedger.total(), calls: judgeLedger.calls() },
    },
  }
  await mkdir(new URL('./results/', import.meta.url), { recursive: true })
  await writeFile(
    new URL('./results/diagram-ablation.json', import.meta.url),
    JSON.stringify(out, null, 2),
    'utf8',
  )
  console.log('\nsummary:', JSON.stringify(summary, null, 2))
  console.log('wrote bench/results/diagram-ablation.json')
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
