/**
 * Frontier control: adjustable operating points on the fidelity-legibility
 * trade.
 *
 * The v0.2 tournament made the frontier visible: a rewrite cannot maximize
 * takeaway-literalism and distribution shift at once (the basic one-pass won
 * judged fidelity by barely moving; the context-rich modes won legibility by
 * moving further). `lambda` in [0,1] picks the point: how much semantic
 * movement to spend buying legibility.
 *
 * What lambda does NOT touch: the fidelity gate. Fidelity is a hard
 * constraint at every point - the frontier adjusts how far the rewrite
 * travels, never what the verifier accepts. Wrong if any lambda value
 * weakens a gate threshold; that would be trading the two dimensions off,
 * which this library never does.
 *
 * lambda modulates three deterministic knobs:
 * 1. inclusion  - which term standings enter the plan (collisions always;
 *                 jargon from ~0.2; audience-rare-but-plain English from ~0.7)
 * 2. movement   - treatment routing bias: preserve the author's words
 *                 (gloss/introduce) at the low end, substitute into the
 *                 audience's vocabulary at the high end
 * 3. directive  - the rewrite instruction strength and how much of the
 *                 audience's native lexicon is injected as sanctioned
 *                 replacements
 */

import type { TermStanding } from '../distribution/residual.js'

export type FrontierPreset = 'verbatim' | 'conservative' | 'balanced' | 'native' | 'immersive'

export const frontierPresets: Record<FrontierPreset, number> = {
  verbatim: 0,
  conservative: 0.25,
  balanced: 0.5,
  native: 0.75,
  immersive: 1,
}

export type FrontierPoint = number | FrontierPreset

export type MovementBias = 'preserve' | 'standard' | 'move'

export type FrontierPolicy = {
  /** Resolved position in [0,1]. */
  readonly lambda: number
  /** Standings that enter the plan's findings at this point. */
  readonly includeStandings: ReadonlySet<TermStanding>
  /** Treatment-routing bias. */
  readonly movementBias: MovementBias
  /** Added to the audience zipf threshold (immersive end demands solidly audience-frequent words). */
  readonly thresholdLift: number
  /** How many native-lexicon terms to inject into the rewrite instruction. */
  readonly nativeVocabLimit: number
  /** Movement directive appended to the rewrite instruction. */
  readonly directive: string
}

export const resolveFrontier = (point: FrontierPoint): number => {
  const lambda = typeof point === 'string' ? frontierPresets[point] : point
  if (lambda === undefined || Number.isNaN(lambda) || lambda < 0 || lambda > 1) {
    throw new Error(`frontier point must be a preset name or a number in [0,1], got ${String(point)}`)
  }
  return lambda
}

const DIRECTIVES: readonly { readonly upTo: number; readonly text: string }[] = [
  {
    upTo: 0.2,
    text: 'MOVEMENT: minimal. Edit ONLY the spans named in the treatment plan; keep every other word and the sentence structure verbatim. The author\'s phrasing is the default and departures need a plan line to justify them.',
  },
  {
    upTo: 0.45,
    text: 'MOVEMENT: conservative. Apply the treatment plan; beyond it, prefer the author\'s phrasing and structure wherever the audience can already parse it.',
  },
  {
    upTo: 0.7,
    text: 'MOVEMENT: balanced. Apply the treatment plan and re-phrase where it makes the passage land more directly for this audience; keep the author\'s structure where it already works.',
  },
  {
    upTo: 0.9,
    text: 'MOVEMENT: native. Re-express the passage in the audience\'s own idiom: their vocabulary, their sentence rhythm, their examples of reference. Structure may change freely; claims may not.',
  },
  {
    upTo: 1,
    text: 'MOVEMENT: immersive. Write the passage as a fluent member of the audience would have written it from scratch, given the same facts and the same takeaway. No trace of the source register should survive; every claim, hedge, and quantity must.',
  },
]

export const frontierPolicy = (point: FrontierPoint = 'balanced'): FrontierPolicy => {
  const lambda = resolveFrontier(point)
  const includeStandings = new Set<TermStanding>(['collision'])
  if (lambda >= 0.2) includeStandings.add('jargon')
  if (lambda >= 0.7) includeStandings.add('plain')
  const movementBias: MovementBias = lambda < 0.35 ? 'preserve' : lambda < 0.7 ? 'standard' : 'move'
  const directive = (DIRECTIVES.find((d) => lambda <= d.upTo) ?? DIRECTIVES[DIRECTIVES.length - 1])!.text
  return {
    lambda,
    includeStandings,
    movementBias,
    thresholdLift: Math.max(0, (lambda - 0.75) * 2.4),
    nativeVocabLimit: Math.round(60 + (400 - 60) * lambda),
    directive,
  }
}
