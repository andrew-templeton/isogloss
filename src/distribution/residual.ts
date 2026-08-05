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

export type TermFinding = {
  readonly term: string
  readonly occurrences: number
  readonly audienceZipf: number
  readonly ambientZipf: number
  readonly standing: TermStanding
  /** Misreading the audience would land on, when standing === 'collision'. */
  readonly misreadAs?: string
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
  collisions: ReadonlyMap<string, string>,
  thresholds: StandingThresholds = defaultThresholds,
): { standing: TermStanding; misreadAs?: string } => {
  // Collision and native matching run over normal forms so possessives and
  // inflections inherit their lemma's entry ("classifier's" -> "classifier").
  for (const form of normalForms(term)) {
    const misreadAs = collisions.get(form)
    if (misreadAs !== undefined) return { standing: 'collision', misreadAs }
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
