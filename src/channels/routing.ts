/**
 * Channel routing: which treatment each flagged term earns, as a function of
 * (standing, load-bearingness, supported channels).
 *
 * Grounding rules, each with its failure condition stated:
 * - Collision terms are substituted (or introduced inline when load-bearing),
 *   NEVER hover-only at first use: the reader who confidently misreads a term
 *   has no reason to hover it.
 * - Non-native terms of art are substituted rather than defined when the
 *   audience owns the concept under other words; defining spends the reader's
 *   budget to teach them a word they didn't need.
 * - Load-bearing coinages that must survive get introduce-then-use
 *   (`the first tranche ("T1")`); after introduction the bare term is free
 *   within the same unit.
 * - Hover-gloss is the zero-marginal-cost channel (attributes don't spend the
 *   inline word budget) - the default for medium/low-risk terms when the
 *   surface supports hovertext.
 */

import type { TermFinding } from '../distribution/residual.js'
import type { AudienceModel } from '../audience/schema.js'
import type { MovementBias } from '../frontier/frontier.js'

export type Treatment =
  | 'keep'
  | 'substitute'
  | 'introduce-then-use'
  | 'hover-gloss'
  | 'inline-gloss'
  | 'link-out'

export type RoutedTerm = TermFinding & {
  readonly treatment: Treatment
  readonly rationale: string
}

export const routeTerm = (
  finding: TermFinding,
  audience: AudienceModel,
  opts: { readonly loadBearing?: boolean; readonly movementBias?: MovementBias } = {},
): RoutedTerm => {
  const hover = audience.channels.includes('hovertext')
  const loadBearing = opts.loadBearing ?? false
  const bias = opts.movementBias ?? 'standard'

  if (finding.standing === 'native') {
    return { ...finding, treatment: 'keep', rationale: 'audience-native vocabulary' }
  }
  if (finding.standing === 'collision') {
    // Collisions are treated at EVERY frontier point and never hover-only:
    // the reader who confidently misreads has no reason to hover. What the
    // frontier changes is whether the author's term survives (disambiguated)
    // or gets replaced.
    if (loadBearing || bias === 'preserve') {
      return {
        ...finding,
        treatment: 'introduce-then-use',
        rationale: `audience reads this as "${finding.misreadAs ?? 'something else'}"; ${loadBearing ? 'load-bearing, so' : 'preserving the author\'s term:'} introduce with an explicit disambiguation at first use`,
      }
    }
    return {
      ...finding,
      treatment: 'substitute',
      rationale: `audience confidently misreads this as "${finding.misreadAs ?? 'something else'}"; hover cannot save a term the reader doesn't know to distrust`,
    }
  }
  if (finding.standing === 'plain') {
    if (bias === 'move') {
      // High-frontier: ordinary English the audience doesn't write gets moved
      // into the vocabulary they do write.
      return {
        ...finding,
        treatment: 'substitute',
        rationale: 'audience-rare plain English: move it into vocabulary the audience actually writes',
      }
    }
    // Ordinary language the audience can parse; only flag heavy repetition.
    return {
      ...finding,
      treatment: finding.occurrences >= 4 && hover ? 'hover-gloss' : 'keep',
      rationale: 'ambient-common: parseable, low risk',
    }
  }
  // jargon
  if (loadBearing) {
    return {
      ...finding,
      treatment: 'introduce-then-use',
      rationale: 'term of art that must survive: gentle first-use introduction, then the bare term is free in this unit',
    }
  }
  if (bias === 'preserve') {
    return {
      ...finding,
      treatment: hover ? 'hover-gloss' : 'inline-gloss',
      rationale: 'preserving the author\'s term: gloss it rather than replace it',
    }
  }
  if (bias === 'move') {
    return {
      ...finding,
      treatment: 'substitute',
      rationale: 'term of art the audience does not own: replace it with their vocabulary',
    }
  }
  if (hover) {
    return {
      ...finding,
      treatment: finding.occurrences >= 3 ? 'hover-gloss' : 'substitute',
      rationale:
        finding.occurrences >= 3
          ? 'recurring term of art: hover-gloss is free against the inline budget'
          : 'incidental term of art: replace it rather than defining it',
    }
  }
  return {
    ...finding,
    treatment: finding.occurrences >= 3 ? 'inline-gloss' : 'substitute',
    rationale: 'no hover channel on this surface: gloss inline once or substitute',
  }
}
