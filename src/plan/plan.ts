/**
 * The measurement + planning pass: source text + audience model in,
 * typed rewrite plan out. Pure (no LLM calls); the LLM layers consume
 * the plan downstream.
 *
 * v0 planning is greedy per-finding over the closed treatment menu; the
 * global minimum-energy formulation (joint optimization over edits under
 * fold constraints) is documented as an open problem in the design spec.
 */

import type { FrequencyTable } from '../distribution/frequency.js'
import { fromText, zipfOfMax } from '../distribution/frequency.js'
import { tokenize, bigrams, type TokenSpan } from '../distribution/tokenize.js'
import { standingOf, type TermFinding } from '../distribution/residual.js'
import { routeTerm, type RoutedTerm } from '../channels/routing.js'
import { foldReport, type Fold, type DiagramPlacement } from '../folds/quanta.js'
import type { AudienceModel } from '../audience/schema.js'
import { nativeTermSet, collisionMap } from '../audience/schema.js'
import { frontierPolicy, type FrontierPoint } from '../frontier/frontier.js'

export type PlannedTerm = RoutedTerm & {
  readonly spans: readonly { readonly start: number; readonly end: number }[]
}

export type RewritePlan = {
  readonly audienceId: string
  /** Frontier position this plan was built at (0 = verbatim, 1 = immersive). */
  readonly frontier: number
  readonly findings: readonly PlannedTerm[]
  readonly folds: readonly Fold[]
  readonly overloadedFolds: number
  /**
   * Share of source tokens that are non-native for this audience. Computed
   * from jargon + collision findings only (never `plain`), so the metric is
   * comparable across frontier points that include different standings.
   */
  readonly nonNativeRate: number
}

const STOP_STANDINGS = new Set(['native'])

export const buildPlan = (
  text: string,
  audience: AudienceModel,
  ambient: FrequencyTable,
  opts: {
    /**
     * A measured audience lexicon (e.g. from `audienceFromCorpus`). When
     * absent, the audience lexicon falls back to ambient English overridden
     * by native tiers and collision lists.
     */
    readonly audienceTable?: FrequencyTable
    /** Operating point on the fidelity-legibility frontier. Default 'balanced'. */
    readonly frontier?: FrontierPoint
    /**
     * Figures placed in this text, for fold-budget credit. Omit to measure the
     * prose alone - which is what every call before the diagram layer did.
     */
    readonly diagrams?: readonly DiagramPlacement[]
  } = {},
): RewritePlan => {
  const source = fromText(text)
  const policy = frontierPolicy(opts.frontier ?? 'balanced')
  const nativeTerms = nativeTermSet(audience)
  const collisions = collisionMap(audience)
  const thresholds = { rareBelow: audience.zipfThreshold + policy.thresholdLift }

  const audienceTable = opts.audienceTable ?? ambient

  const tokens = tokenize(text)
  const spansByTerm = new Map<string, TokenSpan[]>()
  for (const t of [...tokens, ...bigrams(tokens)]) {
    const arr = spansByTerm.get(t.term)
    if (arr === undefined) spansByTerm.set(t.term, [t])
    else arr.push(t)
  }

  const findings: PlannedTerm[] = []
  for (const [term, spans] of spansByTerm) {
    // Only unigrams are frequency-scored in v0; bigrams surface only via
    // collision lists (multi-word terms of art must be declared, not inferred).
    const isBigram = term.includes(' ')
    const { standing, misreadAs, misreadings, substituteWith } = standingOf(
      term,
      audienceTable,
      ambient,
      nativeTerms,
      collisions,
      thresholds,
    )
    if (isBigram && standing !== 'collision') continue
    if (STOP_STANDINGS.has(standing)) continue
    if (!policy.includeStandings.has(standing)) continue
    const finding: TermFinding = {
      term,
      occurrences: spans.length,
      audienceZipf: zipfOfMax(audienceTable, term),
      ambientZipf: zipfOfMax(ambient, term),
      standing,
      ...(misreadAs !== undefined ? { misreadAs } : {}),
      ...(misreadings !== undefined ? { misreadings } : {}),
      ...(substituteWith !== undefined ? { substituteWith } : {}),
    }
    const routed = routeTerm(finding, audience, { movementBias: policy.movementBias })
    if (routed.treatment === 'keep') continue // routed to no-op; keep the plan high-signal
    findings.push({
      ...routed,
      spans: spans.map((s) => ({ start: s.start, end: s.end })),
    })
  }
  findings.sort((a, b) => b.occurrences - a.occurrences)

  const nonNative = new Set(findings.filter((f) => f.standing !== 'plain').map((f) => f.term))
  const folds = foldReport(text, nonNative, {
    foldWords: audience.foldWords,
    cap: audience.quantaPerFold,
    ...(opts.diagrams === undefined ? {} : { diagrams: opts.diagrams }),
  })

  const totalTokens = tokens.length
  let nonNativeTokens = 0
  for (const f of findings) {
    if (f.standing !== 'plain') nonNativeTokens += f.spans.length
  }

  return {
    audienceId: audience.id,
    frontier: policy.lambda,
    findings,
    folds,
    overloadedFolds: folds.filter((f) => f.overloaded).length,
    nonNativeRate: totalTokens === 0 ? 0 : nonNativeTokens / totalTokens,
  }
}
