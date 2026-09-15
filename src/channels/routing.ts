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
 * - A CONCEPT the audience does not own under any word cannot be substituted -
 *   there is no owned concept to substitute toward. It must be introduced, and
 *   on a surface that supports figures a diagram is the cheapest introduction
 *   available: it is the only treatment that carries several novel quanta for
 *   the price of one (see `folds/quanta.ts`). Term-level routing never selects
 *   a diagram - a word is not a diagram; only `routeConcept` does.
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
  | 'diagram'
  | 'hover-diagram'

export type RoutedTerm = TermFinding & {
  readonly treatment: Treatment
  readonly rationale: string
  /**
   * The sanctioned replacement, when the audience model names one. Carried
   * structurally as well as in the rationale prose so a consumer can enforce
   * the substitution instead of hoping the rephraser reads the sentence.
   * Only collisions declare one today (`CollisionTerm.substituteWith`); a
   * jargon term routed to `substitute` has no declared target, which is why
   * this stays optional rather than becoming part of the treatment.
   */
  readonly target?: string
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
    //
    // Every misreading is named, not just the first. A merged audience can
    // hold several, and a disambiguation written against one of two
    // misreadings leaves the other reader exactly as lost. The single-sense
    // string is unchanged, so plans over unmerged audiences read as before.
    const reads =
      finding.misreadings === undefined || finding.misreadings.length <= 1
        ? `"${finding.misreadAs ?? 'something else'}"`
        : finding.misreadings.map((m) => `"${m.misreadAs}"`).join(' or ')
    const target = finding.substituteWith
    if (loadBearing || bias === 'preserve') {
      return {
        ...finding,
        treatment: 'introduce-then-use',
        rationale: `audience reads this as ${reads}; ${loadBearing ? 'load-bearing, so' : 'preserving the author\'s term:'} introduce with an explicit disambiguation at first use`,
      }
    }
    return {
      ...finding,
      treatment: 'substitute',
      ...(target !== undefined ? { target } : {}),
      rationale:
        target === undefined
          ? `audience confidently misreads this as ${reads}; hover cannot save a term the reader doesn't know to distrust`
          : `audience confidently misreads this as ${reads}; hover cannot save a term the reader doesn't know to distrust - use the audience model's sanctioned replacement "${target}"`,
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

/**
 * ---------------------------------------------------------------------------
 * Concept-level routing: the diagram layer.
 * ---------------------------------------------------------------------------
 *
 * The lexical layer asks "does the reader keep this WORD?" and its answer is
 * always another word. That answer is unavailable exactly when the concept
 * itself is off the reader's manifold: `manifold.ts` measures a residual to
 * the nearest concept the audience owns, and above a threshold there is
 * nothing to substitute toward. Today the only remaining move is
 * introduce-then-use, which spends inline budget in a fold that is usually
 * already over cap.
 *
 * A figure is the third option, and it is not a stylistic upgrade - it has a
 * different cost structure. Every prose treatment either spends fold budget
 * (`inline-gloss`, `introduce-then-use`), is free but passive (`hover-gloss`),
 * or is budget-neutral (`substitute`). A diagram is the only treatment that
 * REDUCES quanta: it absorbs several novel terms and numbers into one chunk
 * the reader takes in a single glance (`folds/quanta.ts`).
 *
 * Two grounding rules, each with its failure condition:
 *
 * - Hover is legitimate here and is NOT legitimate for collisions. The reason
 *   collisions may never be hover-only is that the reader misreads them
 *   confidently and so has no reason to hover. A foreign concept is the
 *   opposite case: the reader knows they are lost, which is precisely the
 *   state that produces a hover. So `hover-diagram` is admissible - except
 *   when the concept is load-bearing, because hover is opt-in and a reader
 *   who declines it cannot follow the argument at all.
 *
 * - The router decides that a figure is OWED. It does not decide what the
 *   figure shows. Residual geometry measures distance, and distance carries
 *   no information about shape; picking `sequence` over `magnitude` is a
 *   judgment about the concept's structure, which is the producer's call from
 *   the closed `FigureKind` menu. Keeping that boundary explicit is what stops
 *   the deterministic layer from laundering a taste call as a measurement.
 */

/**
 * The closed menu of figure shapes. Deliberately small and deliberately about
 * STRUCTURE rather than decoration: each kind names something prose can only
 * serialize, which is the reason a figure earns its space at all.
 *
 * - `sequence`     ordered steps or a pipeline; prose imposes order one clause
 *                  at a time and the reader has to hold the accumulating stack.
 * - `loop`         feedback: an output that re-enters as an input. Prose can
 *                  only say "back to", which reads as a jump, not a cycle.
 * - `threshold`    a cut point and what happens either side of it.
 * - `magnitude`    relative size across several quantities.
 * - `state-space`  discrete states and the transitions between them.
 * - `partition`    a whole divided into parts that exhaust it.
 * - `mapping`      correspondence between two sets: this term over here IS
 *                  that one over there. The cross-register case.
 */
export const FIGURE_KINDS = [
  'sequence',
  'loop',
  'threshold',
  'magnitude',
  'state-space',
  'partition',
  'mapping',
] as const
export type FigureKind = (typeof FIGURE_KINDS)[number]

/** Whether a document concept sits on the audience's manifold or off it. */
export type ConceptStanding = 'near' | 'foreign'

/**
 * A concept measured against the audience's manifold. Structural rather than
 * imported from `manifold.ts` so this module stays free of the embedding
 * layer: routing is a decision over numbers, not over vectors.
 */
export type ConceptFinding = {
  readonly concept: string
  /** Nearest concept the audience already owns. */
  readonly nearestOwnedConcept: string
  /** 1 - cosine similarity to that concept. Higher = more foreign. */
  readonly residual: number
  /** Whether the document's argument fails without this concept. */
  readonly loadBearing: boolean
}

export type RoutedConcept = ConceptFinding & {
  readonly standing: ConceptStanding
  readonly treatment: Treatment
  readonly rationale: string
}

/**
 * Residual above which a concept is treated as foreign.
 *
 * 0.75, derived from the only measurement in this repo of how similar two
 * phrasings must be to count as the same concept. `run-concept-equivalence.ts`
 * selects a cosine cut per leave-one-block-out fold and applies it to the held
 * out block ([`bench/results/concept-equivalence.json`]): the four folds choose
 * 0.2405 / 0.2657 / 0.2619 / 0.2410 similarity at 0.825 pooled accuracy
 * [0.7375, 0.900] and AUC 0.869. As residual (1 - cosine) that is a band of
 * [0.7343, 0.7595]; 0.75 is the fold mean (0.7477) rounded, and sits inside
 * every fold's choice.
 *
 * Two things this replaces and one it assumes.
 *
 * Replaces, first: the prior value was 0.6, which is 0.40 similarity - below
 * all four measured cuts, and low enough that 35 of the 48 verified
 * cross-register equivalents in the frozen corpus score under it. Those are
 * pairs three adversarial referees voted equivalent, and the router was calling
 * them foreign and issuing a figure instead of the substitution they license.
 * Replaces, second: the claim that the diagram bench would move this number.
 * It would not - that bench measures whether a figure helps once one is owed,
 * and cannot see a concept wrongly declared to owe one.
 *
 * The direction is deliberate rather than conservative, because the two errors
 * are not caught by the same things. A false `near` proposes a substitution
 * toward a concept the reader does not own, and `verify/equivalence.ts` fails
 * closed on it downstream (all judges must affirm). A false `foreign` spends
 * fold budget on a figure nothing asked for, and no gate downstream can see
 * it: the figure is faithful, it is simply unnecessary. Shading toward 0.6 to
 * be safe buys protection on the guarded side and pays for it on the unguarded
 * one.
 *
 * Assumes: that a cut measured over cross-register TERM phrasings transfers to
 * document-concept-vs-owned-concept distance. Both are "is this the same thing
 * under other words", both are embedded as bare noun phrases by the same
 * embedder, but they are not the same object. Wrong if the diagram bench's
 * blinded legibility read finds figures at 0.75 land on concepts readers
 * already had - in which case the cut is too high and the corpus does not
 * transfer. Measuring the cut on concept/owned-concept pairs directly is the
 * repair, and needs a corpus that does not exist yet.
 *
 * Results committed before this change were produced at 0.6; `boundary-mapping`,
 * `concept-equivalence`, and the frontier sweep do not read this constant, but
 * any re-run of `run-diagram-ablation.ts` will differ from a pre-0.5.0 run.
 */
export const DEFAULT_FOREIGN_ABOVE = 0.75

export const routeConcept = (
  finding: ConceptFinding,
  audience: AudienceModel,
  opts: { readonly foreignAbove?: number } = {},
): RoutedConcept => {
  const foreignAbove = opts.foreignAbove ?? DEFAULT_FOREIGN_ABOVE
  const standing: ConceptStanding = finding.residual > foreignAbove ? 'foreign' : 'near'
  const midProse = audience.channels.includes('mid-prose-viz')
  const hoverViz = audience.channels.includes('hover-viz')

  if (standing === 'near') {
    return {
      ...finding,
      standing,
      treatment: 'substitute',
      rationale: `maps onto owned concept "${finding.nearestOwnedConcept}" (residual ${finding.residual.toFixed(2)}); the owned concept IS the substitution target`,
    }
  }
  if (midProse) {
    return {
      ...finding,
      standing,
      treatment: 'diagram',
      rationale: `foreign to this audience (residual ${finding.residual.toFixed(2)}): no owned concept to substitute toward, and this surface supports figures - introduce it with one, anchored on "${finding.nearestOwnedConcept}"`,
    }
  }
  if (hoverViz && !finding.loadBearing) {
    return {
      ...finding,
      standing,
      treatment: 'hover-diagram',
      rationale: `foreign (residual ${finding.residual.toFixed(2)}) but not load-bearing: a hover figure costs nothing inline, and a reader who knows they are lost has a reason to hover`,
    }
  }
  return {
    ...finding,
    standing,
    treatment: 'introduce-then-use',
    rationale: finding.loadBearing
      ? `foreign (residual ${finding.residual.toFixed(2)}) AND load-bearing: hover is opt-in and the argument fails without this, so introduce it inline via "${finding.nearestOwnedConcept}"`
      : `foreign (residual ${finding.residual.toFixed(2)}) and this surface supports no figure channel: introduce it inline via "${finding.nearestOwnedConcept}"`,
  }
}

/** True for the two treatments that place a figure. */
export const isDiagramTreatment = (t: Treatment): boolean =>
  t === 'diagram' || t === 'hover-diagram'
