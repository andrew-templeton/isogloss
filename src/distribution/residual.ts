/**
 * Per-term residuals between a source document's distribution and a target
 * audience's distribution, with an ambient-language reference to separate
 * "ordinary English the audience just doesn't write" from "register jargon."
 */

import type { FrequencyTable } from './frequency.js'
import { zipfOfMax } from './frequency.js'
import { normalForms } from './tokenize.js'

/**
 * Where a term sits relative to the audience:
 * - `native`          audience-frequent (or whitelisted native tier)
 * - `plain`           audience-rare but ambient-common: ordinary language, parseable
 * - `jargon`          rare in both audience and ambient: term of art / coinage
 * - `collision`       audience confidently MISREADS it (frequency-invisible; supplied
 *                     by the audience model or an LLM persona sweep, never inferred
 *                     from counts alone)
 */
export type TermStanding = 'native' | 'plain' | 'jargon' | 'collision'

/**
 * One way an audience misreads a term, with the replacement its model
 * sanctions. Structural rather than imported from `audience/schema.ts` so this
 * module stays free of the audience layer.
 *
 * A term can carry SEVERAL of these. Misreading is a relation between a term
 * and a reader, so merging two audiences that misread the same word
 * differently ("holdout" to a clinician is not "holdout" to a statistician)
 * yields two senses, and collapsing them to one loses the disambiguation the
 * rephrase prompt needs to write against.
 */
export type CollisionSense = {
  readonly misreadAs: string
  readonly substituteWith?: string
}

export type TermFinding = {
  readonly term: string
  readonly occurrences: number
  readonly audienceZipf: number
  readonly ambientZipf: number
  readonly standing: TermStanding
  /**
   * Misreading the audience would land on, when standing === 'collision'.
   * The first of `misreadings` - kept as a scalar because every consumer
   * written before merged audiences existed reads this field.
   */
  readonly misreadAs?: string
  /** Every distinct misreading this audience holds for the term. */
  readonly misreadings?: readonly CollisionSense[]
  /** Sanctioned plain replacement from the audience model, when one exists. */
  readonly substituteWith?: string
}

export type StandingThresholds = {
  /** Zipf (log10 per-billion) below which a term counts as rare. */
  readonly rareBelow: number
}

export const defaultThresholds: StandingThresholds = { rareBelow: 3.3 }

export const standingOf = (
  term: string,
  audience: FrequencyTable,
  ambient: FrequencyTable,
  nativeTerms: ReadonlySet<string>,
  collisions: ReadonlyMap<string, readonly CollisionSense[]>,
  thresholds: StandingThresholds = defaultThresholds,
): {
  standing: TermStanding
  misreadAs?: string
  misreadings?: readonly CollisionSense[]
  substituteWith?: string
} => {
  // Collision and native matching run over normal forms so possessives and
  // inflections inherit their lemma's entry ("classifier's" -> "classifier").
  for (const form of normalForms(term)) {
    const senses = collisions.get(form)
    if (senses !== undefined && senses.length > 0) {
      const first = senses[0] as CollisionSense
      // First sense that names a replacement wins; senses are in audience-model
      // order, so this is the earliest-declared audience's sanctioned target.
      const substituteWith = senses.find((s) => s.substituteWith !== undefined)?.substituteWith
      return {
        standing: 'collision',
        misreadAs: first.misreadAs,
        misreadings: senses,
        ...(substituteWith !== undefined ? { substituteWith } : {}),
      }
    }
  }
  for (const form of normalForms(term)) {
    if (nativeTerms.has(form)) return { standing: 'native' }
  }
  const audienceZ = zipfOfMax(audience, term)
  const ambientZ = zipfOfMax(ambient, term)
  if (audienceZ >= thresholds.rareBelow) return { standing: 'native' }
  if (ambientZ >= thresholds.rareBelow) return { standing: 'plain' }
  return { standing: 'jargon' }
}
