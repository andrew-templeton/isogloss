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
import { foldReport, type Fold } from '../folds/quanta.js'
import type { AudienceModel } from '../audience/schema.js'
import { nativeTermSet, collisionMap } from '../audience/schema.js'

export type PlannedTerm = RoutedTerm & {
  readonly spans: readonly { readonly start: number; readonly end: number }[]
}

export type RewritePlan = {
  readonly audienceId: string
  readonly findings: readonly PlannedTerm[]
  readonly folds: readonly Fold[]
  readonly overloadedFolds: number
  /** Share of source tokens that are non-native for this audience. */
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
  } = {},
): RewritePlan => {
  const source = fromText(text)
  const nativeTerms = nativeTermSet(audience)
  const collisions = collisionMap(audience)
  const thresholds = { rareBelow: audience.zipfThreshold }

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
    const { standing, misreadAs } = standingOf(
      term,
      audienceTable,
      ambient,
      nativeTerms,
      collisions,
      thresholds,
    )
    if (isBigram && standing !== 'collision') continue
    if (STOP_STANDINGS.has(standing)) continue
    if (standing === 'plain') continue // parseable; keep the plan high-signal
    const finding: TermFinding = {
      term,
      occurrences: spans.length,
      audienceZipf: zipfOfMax(audienceTable, term),
      ambientZipf: zipfOfMax(ambient, term),
      standing,
      ...(misreadAs !== undefined ? { misreadAs } : {}),
    }
    const routed = routeTerm(finding, audience)
    findings.push({
      ...routed,
      spans: spans.map((s) => ({ start: s.start, end: s.end })),
    })
  }
  findings.sort((a, b) => b.occurrences - a.occurrences)

  const nonNative = new Set(findings.map((f) => f.term))
  const folds = foldReport(text, nonNative, {
    foldWords: audience.foldWords,
    cap: audience.quantaPerFold,
  })

  const totalTokens = tokens.length
  let nonNativeTokens = 0
  for (const f of findings) nonNativeTokens += f.spans.length

  return {
    audienceId: audience.id,
    findings,
    folds,
    overloadedFolds: folds.filter((f) => f.overloaded).length,
    nonNativeRate: totalTokens === 0 ? 0 : nonNativeTokens / totalTokens,
  }
}
