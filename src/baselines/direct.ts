/**
 * Direct forward-pass baselines: what you get WITHOUT the isogloss
 * machinery, so the machinery's value is measurable instead of asserted.
 *
 * Two priming levels:
 *
 * - `basic`: the audience stated in a few words, nothing else - the prompt
 *   a person types when they ask a chat model to "rewrite this for a PE
 *   partner". No plan, no vocabulary injection, no ban list, no gate.
 *
 * - `advanced`: the SAME context the technical pipeline consumes - the full
 *   audience-model JSON (persona card, native tiers, collision list with
 *   misreadings, banned phrases, fold budget) pasted into the context
 *   window - but the model does the whole job in one forward pass: it must
 *   find the offending terms, decide treatments, and rewrite, with no
 *   deterministic measurement pass and no verification gate.
 *
 * Both receive the author's intended takeaway when provided, exactly as the
 * pipeline's producer does: the comparison isolates SCAFFOLDING (measure ->
 * plan -> rephrase -> verify vs one forward pass), not information access.
 */

import { z } from 'zod'
import { generateStructured, type JsonLlm } from '../llm/adapter.js'
import type { AudienceModel } from '../audience/schema.js'

export type DirectMode = 'basic' | 'advanced'

export const DirectResultSchema = z.object({
  rephrased: z.string(),
})
export type DirectResult = z.infer<typeof DirectResultSchema>

/** A few words naming the audience, derived from the model's name. */
export const audienceInAFewWords = (audience: AudienceModel): string =>
  audience.name.toLowerCase().startsWith('a ') || audience.name.toLowerCase().startsWith('an ')
    ? audience.name
    : `a ${audience.name}`

export const buildDirectPrompt = (
  text: string,
  audience: AudienceModel,
  opts: { readonly mode: DirectMode; readonly intendedTakeaway?: string },
): { system: string; user: string } => {
  const intent =
    opts.intendedTakeaway === undefined
      ? ''
      : `\n\nINTENDED TAKEAWAY (must land with this reader):\n${opts.intendedTakeaway}`

  if (opts.mode === 'basic') {
    return {
      system: `Rewrite the passage so it is clear and compelling for ${audienceInAFewWords(audience)}. Preserve every claim.`,
      user: `${text}${intent}`,
    }
  }

  const config = JSON.stringify(
    {
      name: audience.name,
      description: audience.description,
      personaCard: audience.personaCard,
      nativeTiers: audience.nativeTiers,
      collisionTerms: audience.collisionTerms,
      bannedPhrases: audience.bannedPhrases,
      knownConcepts: audience.knownConcepts,
      quantaPerFold: audience.quantaPerFold,
      foldWords: audience.foldWords,
      channels: audience.channels,
    },
    null,
    2,
  )
  return {
    system: [
      'You rewrite prose for a specific audience while preserving the intended takeaway exactly.',
      'Below is the full audience model this reader is described by. Use it: prefer their',
      'native vocabulary, avoid or replace terms they would misread (collisionTerms lists the',
      'misreadings), never use the banned phrases, and respect the working-memory budget',
      '(quantaPerFold new ideas per ~foldWords words). Preserve every claim: same commitments,',
      'same hedges, same quantities.',
      '',
      `AUDIENCE MODEL (JSON):\n${config}`,
    ].join('\n'),
    user: `${text}${intent}`,
  }
}

export const directRephrase = async (
  llm: JsonLlm,
  text: string,
  audience: AudienceModel,
  opts: { readonly mode: DirectMode; readonly intendedTakeaway?: string },
): Promise<DirectResult> => {
  const prompt = buildDirectPrompt(text, audience, opts)
  return generateStructured(llm, {
    schemaName: 'direct_rephrase',
    schema: DirectResultSchema,
    system: prompt.system,
    user: prompt.user,
  })
}
