/**
 * Concept and takeaway extraction.
 *
 * The intended takeaway is extracted and FROZEN before any rewriting begins:
 * equivalence judges bind to this fixed object, never to a judge's
 * on-the-fly reading of the source.
 */

import { z } from 'zod'
import { generateStructured, type JsonLlm } from '../llm/adapter.js'

export const ExtractedConceptSchema = z.object({
  name: z.string(),
  /** Verbatim substring of the source where the concept is anchored. */
  quote: z.string(),
  /** Whether the document's argument fails without this concept. */
  loadBearing: z.boolean(),
  explanation: z.string(),
})
export type ExtractedConcept = z.infer<typeof ExtractedConceptSchema>

const ConceptsSchema = z.object({ concepts: z.array(ExtractedConceptSchema) })

export const extractConcepts = (llm: JsonLlm, text: string): Promise<{ concepts: ExtractedConcept[] }> =>
  generateStructured(llm, {
    schemaName: 'concepts',
    schema: ConceptsSchema,
    system:
      'You are a precise analyst of technical prose. Extract the distinct concepts a reader must hold to follow the passage. A concept is an idea, mechanism, or relationship - not a vocabulary word. Quote the anchoring span verbatim. Mark loadBearing true only when the passage\'s point fails without the concept.',
    user: text,
  })

export const TakeawaySchema = z.object({
  /** One or two sentences: what the author needs the reader to walk away believing. */
  takeaway: z.string(),
  claims: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      loadBearing: z.boolean(),
    }),
  ),
})
export type Takeaway = z.infer<typeof TakeawaySchema>

export const extractTakeaway = (llm: JsonLlm, text: string): Promise<Takeaway> =>
  generateStructured(llm, {
    schemaName: 'takeaway',
    schema: TakeawaySchema,
    system:
      'Extract the intended takeaway of the passage: the belief the author needs the reader to hold afterward, plus the individual claims that compose it. Mark loadBearing true for claims that must survive any rephrasing verbatim in meaning (not in wording).',
    user: text,
  })
