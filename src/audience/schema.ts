/**
 * The audience model: everything the engine knows about the target reader,
 * as reviewable data (JSON in git), never as prose buried in a prompt.
 */

import { z } from 'zod'

export const ChannelSchema = z.enum([
  'plaintext',
  'hovertext',
  'hover-viz',
  'mid-prose-viz',
  'interactive',
  'link-out',
])
export type Channel = z.infer<typeof ChannelSchema>

export const NativeTierSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** Terms the audience owns even though the ambient baseline scores them rare. */
  terms: z.array(z.string()),
})
export type NativeTier = z.infer<typeof NativeTierSchema>

export const CollisionTermSchema = z.object({
  term: z.string(),
  /** What the audience will confidently (mis)read the term as. */
  misreadAs: z.string(),
  /** Sanctioned plain replacement, if one exists. */
  substituteWith: z.string().optional(),
})
export type CollisionTerm = z.infer<typeof CollisionTermSchema>

export const AudienceModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /**
   * Reader model used verbatim by persona judges. Write it like a character
   * card: fluencies, gaps, patience, what makes them stop trusting the text.
   * Default disposition should be a MOTIVATED reader; hostile is a labeled
   * variant, never the default.
   */
  personaCard: z.string(),
  /** Zipf (log10 per-billion) below which a term is rare for this audience. */
  zipfThreshold: z.number().default(3.3),
  /** Vocabulary tiers the audience owns despite baseline rarity. */
  nativeTiers: z.array(NativeTierSchema).default([]),
  /** Terms the audience confidently misreads; frequency models cannot see these. */
  collisionTerms: z.array(CollisionTermSchema).default([]),
  /**
   * Phrases banned from generated output (e.g. the stylistic signature of
   * LLM prose). Enforced mechanically after rephrasing, not left to the model.
   */
  bannedPhrases: z.array(z.string()).default([]),
  /** Concept names the audience is assumed to already own (their frontier). */
  knownConcepts: z.array(z.string()).default([]),
  /** Max NOVEL quanta (first-use non-native terms + figures) per fold. */
  quantaPerFold: z.number().int().positive().default(4),
  /** Fold size for plain-text/markdown surfaces, in words. */
  foldWords: z.number().int().positive().default(180),
  /** Rich-content channels the delivery surface supports. */
  channels: z.array(ChannelSchema).default(['plaintext', 'link-out']),
})
export type AudienceModel = z.infer<typeof AudienceModelSchema>

export const parseAudienceModel = (raw: unknown): AudienceModel =>
  AudienceModelSchema.parse(raw)

export const nativeTermSet = (audience: AudienceModel): Set<string> => {
  const s = new Set<string>()
  for (const tier of audience.nativeTiers) {
    for (const t of tier.terms) s.add(t.toLowerCase())
  }
  return s
}

export const collisionMap = (audience: AudienceModel): Map<string, string> => {
  const m = new Map<string, string>()
  for (const c of audience.collisionTerms) m.set(c.term.toLowerCase(), c.misreadAs)
  return m
}
