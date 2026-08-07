/**
 * Audience-grounded rephrasing.
 *
 * The rewriter is conditioned on (a) the typed rewrite plan, (b) the
 * audience's native vocabulary injected directly into the instruction
 * (corpus-grounded reformulation: steering word choice by listing the
 * sanctioned replacement vocabulary), and (c) a hard ban list enforced
 * mechanically after generation - LLM-rewritten prose at scale otherwise
 * re-introduces the stylistic signature of LLM prose.
 */

import { z } from 'zod'
import { generateStructured, type JsonLlm } from '../llm/adapter.js'
import type { AudienceModel } from '../audience/schema.js'
import type { RewritePlan } from '../plan/plan.js'
import { frontierPolicy, type FrontierPoint } from '../frontier/frontier.js'
import { FIGURE_KINDS, type RoutedConcept } from '../channels/routing.js'
import type { DiagramPlacement } from '../folds/quanta.js'

const EditSchema = z.object({
  term: z.string(),
  treatment: z.string(),
  before: z.string(),
  after: z.string(),
  rationale: z.string(),
})

/**
 * A figure the rewrite calls for, as a SPEC rather than markup. isogloss emits
 * what the figure must show and leaves rendering to the caller: the root export
 * is pure computation, and a library that grew an SVG backend would be choosing
 * a rendering stack on every consumer's behalf.
 */
export const DiagramSpecSchema = z.object({
  id: z.string(),
  kind: z.enum(FIGURE_KINDS),
  /** The foreign concept this figure introduces. */
  concept: z.string(),
  /** What the figure must convey, in enough detail to render from. */
  mustShow: z.string(),
  /**
   * Terms and numbers the figure carries, so fold accounting can charge them
   * to the figure instead of to the prose. Must appear in the figure itself.
   */
  absorbs: z.array(z.string()),
  /** Verbatim phrase in the rewrite after which the figure is placed. */
  placeAfter: z.string(),
  /** Text alternative carrying the same information as the figure. */
  altText: z.string(),
})
export type DiagramSpec = z.infer<typeof DiagramSpecSchema>

export const RephraseResultSchema = z.object({
  rephrased: z.string(),
  edits: z.array(EditSchema),
})

/**
 * The diagram-bearing variant. Kept as a SEPARATE schema rather than an
 * optional field because `strictify` marks every property required, so a
 * `diagrams` key added to the base schema would change the JSON schema sent on
 * every call - including the calls that produced every bench result in
 * `bench/results/`. Requests without a diagram plan therefore go out byte-for-
 * byte as they did before this layer existed.
 */
export const RephraseWithDiagramsSchema = z.object({
  rephrased: z.string(),
  edits: z.array(EditSchema),
  diagrams: z.array(DiagramSpecSchema),
})

export type RephraseResult = z.infer<typeof RephraseResultSchema> & {
  readonly diagrams?: readonly DiagramSpec[]
}

export const buildRephrasePrompt = (
  text: string,
  plan: RewritePlan,
  audience: AudienceModel,
  opts: {
    readonly frozenSpans?: readonly string[]
    readonly intendedTakeaway?: string
    /** Frontier operating point; defaults to the plan's own position. */
    readonly frontier?: FrontierPoint
    /**
     * Concepts routed to a figure by `routeConcept`. Empty or absent leaves
     * both the system and user prompt byte-identical to the pre-diagram text.
     */
    readonly diagramPlan?: readonly RoutedConcept[]
  } = {},
): { system: string; user: string } => {
  const policy = frontierPolicy(opts.frontier ?? plan.frontier)
  const diagramPlan = opts.diagramPlan ?? []
  const nativeVocab = audience.nativeTiers.flatMap((t) => t.terms)
  const planLines = plan.findings
    .map((f) => {
      const collision = f.misreadAs === undefined ? '' : ` (audience misreads as: ${f.misreadAs})`
      return `- "${f.term}" x${f.occurrences} -> ${f.treatment}${collision}: ${f.rationale}`
    })
    .join('\n')
  const frozen =
    (opts.frozenSpans ?? []).length === 0
      ? ''
      : `\n\nFROZEN SPANS - reproduce byte-for-byte, never rephrase; if one contains a flagged term, add a one-clause plain-language lead-in BEFORE the span:\n${(opts.frozenSpans ?? []).map((s) => `<<<${s}>>>`).join('\n')}`

  // Appended only when the plan carries figure-routed concepts, so the
  // instruction text for every prior measurement is unchanged.
  const diagramRules =
    diagramPlan.length === 0
      ? []
      : [
          `8. FIGURES. The concepts listed under FIGURE PLAN sit off this audience's conceptual map: there is no word of theirs to swap in, so each needs introducing rather than translating, and this surface renders figures. For each one, emit an entry in the diagrams array. Emit a SPEC, never markup or SVG - describe what the figure must show precisely enough that an illustrator could draw it without reading the source.`,
          `9. Pick each figure's kind from exactly this menu: ${FIGURE_KINDS.join(', ')}. Pick by the concept's STRUCTURE - ordered steps are a sequence, an output that re-enters as an input is a loop, a cut point is a threshold, relative sizes are a magnitude, discrete states are a state-space, an exhaustive division is a partition, a correspondence between two vocabularies is a mapping. If a concept has none of those shapes, it does not need a figure: leave it out and introduce it in prose instead.`,
          `10. A figure is held to the SAME fidelity standard as the prose: it may only show what the source supports. Do not invent a quantity, a step, a threshold value, or a causal arrow to make a picture look finished. If the source does not say what happens past the cut point, the figure does not either.`,
          `11. In "absorbs", list the terms and numbers the figure itself carries (labels, axis values, node names). Those move out of the reader's per-screen budget only if they are genuinely IN the figure, so do not list material the figure does not show.`,
          `12. "placeAfter" must be a verbatim phrase from your own rewritten text, and the figure belongs near the material it explains - the same screenful, not an appendix.`,
        ]

  const system = [
    'You rewrite prose for a specific audience while preserving the intended takeaway exactly.',
    '',
    `AUDIENCE: ${audience.personaCard}`,
    '',
    'RULES:',
    '1. Preserve every claim: same commitments, same hedges, same quantities. Do not weaken, strengthen, or drop qualifiers. Surfacing an implication the audience needs (a consequence the source states only implicitly) is allowed; inventing information is not.',
    '2. Apply the treatment plan below. "substitute" = replace with vocabulary the audience owns. "introduce-then-use" = keep the term but introduce it gently at first use (e.g.: pre-agreed checkpoints ("gates")), after which the bare term is free. "hover-gloss" = keep the term and emit a one-sentence plain gloss for it in the edits list (the rendering surface attaches it on hover). "inline-gloss" = keep the term with a brief appositive gloss at first use.',
    `3. STRONGLY prefer words from the audience's native vocabulary when choosing replacements: ${nativeVocab.slice(0, policy.nativeVocabLimit).join(', ')}`,
    `4. NEVER use these phrases: ${audience.bannedPhrases.join('; ')}`,
    '5. Match the source\'s register of confidence and its length within reason. No marketing energy. No filler added to dilute density - fewer, clearer sentences beat padding.',
    '6. Report every change in the edits array with the before/after phrasing.',
    `7. ${policy.directive}`,
    ...diagramRules,
  ].join('\n')

  // The producer sees the author's intent (what must land with the reader);
  // the equivalence JUDGES never do - they adjudicate a blind retell against
  // it out-of-band. Intent here licenses surfacing implications the takeaway
  // requires; it never licenses new information.
  const intent =
    opts.intendedTakeaway === undefined
      ? ''
      : `\n\nINTENDED TAKEAWAY (must land with this reader; surface it if the source leaves it implicit):\n${opts.intendedTakeaway}`
  const figurePlan =
    diagramPlan.length === 0
      ? ''
      : `\n\nFIGURE PLAN - concepts measured off this audience's conceptual map, each owed a figure:\n${diagramPlan
          .map(
            (c) =>
              `- "${c.concept}" (distance from their nearest owned concept "${c.nearestOwnedConcept}": ${c.residual.toFixed(2)}${c.loadBearing ? '; LOAD-BEARING - the argument fails without it' : ''}) -> ${c.treatment}`,
          )
          .join('\n')}`
  const user = `TREATMENT PLAN:\n${planLines}${figurePlan}${intent}\n\nSOURCE TEXT:\n${text}${frozen}`
  return { system, user }
}

export const rephrase = async (
  llm: JsonLlm,
  text: string,
  plan: RewritePlan,
  audience: AudienceModel,
  opts: {
    readonly frozenSpans?: readonly string[]
    readonly intendedTakeaway?: string
    readonly frontier?: FrontierPoint
    readonly diagramPlan?: readonly RoutedConcept[]
  } = {},
): Promise<RephraseResult> => {
  const prompt = buildRephrasePrompt(text, plan, audience, opts)
  // Schema selection mirrors the prompt gating: no figure plan means the exact
  // request shape that produced the existing bench results.
  if ((opts.diagramPlan ?? []).length === 0) {
    return generateStructured(llm, {
      schemaName: 'rephrase',
      schema: RephraseResultSchema,
      system: prompt.system,
      user: prompt.user,
    })
  }
  return generateStructured(llm, {
    schemaName: 'rephrase_with_figures',
    schema: RephraseWithDiagramsSchema,
    system: prompt.system,
    user: prompt.user,
  })
}

/**
 * Turns emitted figure specs into fold-accounting placements by locating each
 * figure's anchor phrase in the rewritten text.
 *
 * A spec whose `placeAfter` is not found is DROPPED rather than placed at a
 * guessed offset: an unplaceable figure would otherwise collect its quanta
 * credit at position zero and flatter the fold report for a figure the reader
 * never reaches. Callers that need to know should compare lengths.
 */
export const diagramPlacements = (
  rewritten: string,
  diagrams: readonly DiagramSpec[],
): readonly DiagramPlacement[] =>
  diagrams.flatMap((d) => {
    const idx = rewritten.indexOf(d.placeAfter)
    return idx < 0 ? [] : [{ id: d.id, at: idx + d.placeAfter.length, absorbs: d.absorbs }]
  })

/** Mechanical post-check: banned phrases must not appear in output. */
export const scanBanned = (text: string, bannedPhrases: readonly string[]): string[] => {
  const lower = text.toLowerCase()
  return bannedPhrases.filter((p) => lower.includes(p.toLowerCase()))
}

/** Mechanical post-check: frozen spans must survive byte-for-byte. */
export const scanFrozen = (text: string, frozenSpans: readonly string[]): string[] =>
  frozenSpans.filter((s) => !text.includes(s))
