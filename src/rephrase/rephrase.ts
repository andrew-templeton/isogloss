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

export const RephraseResultSchema = z.object({
  rephrased: z.string(),
  edits: z.array(
    z.object({
      term: z.string(),
      treatment: z.string(),
      before: z.string(),
      after: z.string(),
      rationale: z.string(),
    }),
  ),
})
export type RephraseResult = z.infer<typeof RephraseResultSchema>

export const buildRephrasePrompt = (
  text: string,
  plan: RewritePlan,
  audience: AudienceModel,
  opts: {
    readonly frozenSpans?: readonly string[]
    readonly intendedTakeaway?: string
    /** Frontier operating point; defaults to the plan's own position. */
    readonly frontier?: FrontierPoint
  } = {},
): { system: string; user: string } => {
  const policy = frontierPolicy(opts.frontier ?? plan.frontier)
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
  ].join('\n')

  // The producer sees the author's intent (what must land with the reader);
  // the equivalence JUDGES never do - they adjudicate a blind retell against
  // it out-of-band. Intent here licenses surfacing implications the takeaway
  // requires; it never licenses new information.
  const intent =
    opts.intendedTakeaway === undefined
      ? ''
      : `\n\nINTENDED TAKEAWAY (must land with this reader; surface it if the source leaves it implicit):\n${opts.intendedTakeaway}`
  const user = `TREATMENT PLAN:\n${planLines}${intent}\n\nSOURCE TEXT:\n${text}${frozen}`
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
  } = {},
): Promise<RephraseResult> => {
  const prompt = buildRephrasePrompt(text, plan, audience, opts)
  return generateStructured(llm, {
    schemaName: 'rephrase',
    schema: RephraseResultSchema,
    system: prompt.system,
    user: prompt.user,
  })
}

/** Mechanical post-check: banned phrases must not appear in output. */
export const scanBanned = (text: string, bannedPhrases: readonly string[]): string[] => {
  const lower = text.toLowerCase()
  return bannedPhrases.filter((p) => lower.includes(p.toLowerCase()))
}

/** Mechanical post-check: frozen spans must survive byte-for-byte. */
export const scanFrozen = (text: string, frozenSpans: readonly string[]): string[] =>
  frozenSpans.filter((s) => !text.includes(s))
