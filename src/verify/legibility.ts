/**
 * Legibility delta: did the rewrite actually move the distribution?
 *
 * Deterministic and free - computed from the same plan machinery run on the
 * original and the rephrased text. This is one side of the two-sided gate;
 * it must never be traded off against the fidelity (equivalence) side.
 */

import type { FrequencyTable } from '../distribution/frequency.js'
import type { AudienceModel } from '../audience/schema.js'
import type { DiagramPlacement } from '../folds/quanta.js'
import { buildPlan, type RewritePlan } from '../plan/plan.js'

export type LegibilityDelta = {
  readonly before: PlanDigest
  readonly after: PlanDigest
  readonly improved: boolean
}

export type PlanDigest = {
  readonly flaggedTerms: number
  readonly collisionTerms: number
  readonly nonNativeRate: number
  readonly overloadedFolds: number
  /** Figures placed in this text. Zero for prose-only measurement. */
  readonly diagrams: number
}

const digest = (plan: RewritePlan): PlanDigest => ({
  flaggedTerms: plan.findings.length,
  collisionTerms: plan.findings.filter((f) => f.standing === 'collision').length,
  nonNativeRate: plan.nonNativeRate,
  overloadedFolds: plan.overloadedFolds,
  diagrams: plan.folds.reduce((a, f) => a + f.diagrams.length, 0),
})

/**
 * `diagrams` credits figures placed in the REWRITE against its fold budget.
 * The source is always measured as prose: it had no figures, and crediting it
 * for the rewrite's would erase the improvement being measured.
 */
export const legibilityDelta = (
  originalText: string,
  rephrasedText: string,
  audience: AudienceModel,
  ambient: FrequencyTable,
  opts: { readonly diagrams?: readonly DiagramPlacement[] } = {},
): LegibilityDelta => {
  const before = digest(buildPlan(originalText, audience, ambient))
  const after = digest(
    buildPlan(rephrasedText, audience, ambient, {
      ...(opts.diagrams === undefined ? {} : { diagrams: opts.diagrams }),
    }),
  )
  const improved =
    after.collisionTerms <= before.collisionTerms &&
    after.nonNativeRate <= before.nonNativeRate &&
    after.overloadedFolds <= before.overloadedFolds &&
    (after.collisionTerms < before.collisionTerms ||
      after.nonNativeRate < before.nonNativeRate ||
      after.overloadedFolds < before.overloadedFolds ||
      after.flaggedTerms < before.flaggedTerms)
  return { before, after, improved }
}
