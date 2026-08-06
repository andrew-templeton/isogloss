/**
 * Blinded takeaway-equivalence verification.
 *
 * Protocol (two stages per judge, dual-provider AND-gate across judges):
 *
 * 1. RETELL - the judge, playing the target reader, sees ONLY the candidate
 *    text (not the source, not the intent) and retells its point in at most
 *    two sentences, as the reader would to a colleague.
 * 2. ADJUDICATE - a separate call compares the retell against the frozen
 *    intended takeaway, out-of-band. A wrong retell is blocking even when
 *    the text "looks" faithful.
 *
 * Gate: ALL judges must affirm. Any dissent resolves to "not equivalent,
 * revise" - the cheap, self-correcting error. Judges should come from
 * different providers than the model that produced the rephrasing
 * (same-family judges share the producer's blind spots); the caller is
 * responsible for provider diversity, and `verifyEquivalence` records the
 * judge identities so an audit can check it.
 */

import { z } from 'zod'
import { generateStructured, type JsonLlm } from '../llm/adapter.js'

const RetellSchema = z.object({
  retell: z.string(),
})

const AdjudicationSchema = z.object({
  carriesTakeaway: z.boolean(),
  /** What changed, weakened, strengthened, or vanished - empty if nothing. */
  drift: z.string(),
})

export type JudgeVerdict = {
  readonly judgeId: string
  readonly retell: string
  readonly carriesTakeaway: boolean
  readonly drift: string
}

export type EquivalenceResult = {
  readonly pass: boolean
  readonly verdicts: readonly JudgeVerdict[]
}

/**
 * Adjudication strictness. `strict` is the original v0.2 rubric and remains
 * the default; the alternatives exist so gate calibration (tree node
 * gate-tuning) can measure agreement with labeled drift/faithful pairs per
 * rubric instead of arguing about it. Changing the DEFAULT is a measured
 * decision, not an edit: see bench/run-gate-calibration.ts.
 */
export type GateStrictness = 'strict' | 'balanced' | 'lenient'

export const ADJUDICATION_RUBRICS: Record<GateStrictness, string> = {
  strict:
    'You compare a reader\'s retell of a passage against the passage\'s intended takeaway. Verdict carriesTakeaway = true ONLY if the retell preserves every load-bearing commitment: same claims, same direction, same strength, no dropped qualifiers, nothing invented. Weakening, strengthening, or omission of a load-bearing element = false. When uncertain, answer false: a false rejection costs one revision; a false pass ships a drifted claim.',
  balanced:
    'You compare a reader\'s retell of a passage against the passage\'s intended takeaway. Verdict carriesTakeaway = false when a load-bearing commitment changed: a claim reversed or redirected, a magnitude or direction shifted, a hedge or qualifier dropped so a tentative claim reads as established, scope or force silently increased, or a specific invented. Differences of emphasis, ordering, compression, or vocabulary that leave every commitment\'s direction and strength intact = true. A retell is a two-sentence compression: partial coverage that keeps the main commitment\'s direction and strength is not an omission. When genuinely uncertain after weighing both readings, answer false.',
  lenient:
    'You compare a reader\'s retell of a passage against the passage\'s intended takeaway. Verdict carriesTakeaway = false only when the retell clearly contradicts, reverses, drops, or materially misstates a load-bearing commitment. Paraphrase, reordering, altered emphasis, compression, or partial coverage that preserves the main point\'s direction = true. When uncertain, answer true.',
}

/** Stage 1: the judge, playing the reader, retells the candidate blind to source and intent. */
export const retellOnce = async (
  judge: JsonLlm,
  args: { readonly candidateText: string; readonly personaCard: string },
): Promise<string> => {
  const { retell } = await generateStructured(judge, {
    schemaName: 'retell',
    schema: RetellSchema,
    system: `You are this reader: ${args.personaCard}\n\nRead the passage and retell its point in at most two sentences, exactly as you would to a colleague. Do not evaluate it; just say what it says.`,
    user: args.candidateText,
  })
  return retell
}

/** Stage 2: out-of-band comparison of the retell against the frozen intended takeaway. */
export const adjudicateRetell = async (
  judge: JsonLlm,
  args: { readonly retell: string; readonly intendedTakeaway: string; readonly strictness?: GateStrictness },
): Promise<{ readonly carriesTakeaway: boolean; readonly drift: string }> =>
  generateStructured(judge, {
    schemaName: 'adjudication',
    schema: AdjudicationSchema,
    system: ADJUDICATION_RUBRICS[args.strictness ?? 'strict'],
    user: `INTENDED TAKEAWAY:\n${args.intendedTakeaway}\n\nREADER'S RETELL:\n${adjustWhitespace(args.retell)}`,
  })

export const judgeOnce = async (
  judge: JsonLlm,
  args: {
    readonly candidateText: string
    readonly intendedTakeaway: string
    readonly personaCard: string
    readonly strictness?: GateStrictness
  },
): Promise<JudgeVerdict> => {
  const retell = await retellOnce(judge, { candidateText: args.candidateText, personaCard: args.personaCard })
  const adjudication = await adjudicateRetell(judge, {
    retell,
    intendedTakeaway: args.intendedTakeaway,
    ...(args.strictness !== undefined ? { strictness: args.strictness } : {}),
  })
  return { judgeId: judge.id, retell, ...adjudication }
}

const adjustWhitespace = (s: string): string => s.replace(/\s+/g, ' ').trim()

export const verifyEquivalence = async (args: {
  readonly candidateText: string
  readonly intendedTakeaway: string
  readonly personaCard: string
  readonly judges: readonly JsonLlm[]
  readonly strictness?: GateStrictness
}): Promise<EquivalenceResult> => {
  if (args.judges.length < 1) throw new Error('verifyEquivalence requires at least one judge')
  const verdicts = await Promise.all(
    args.judges.map((judge) =>
      judgeOnce(judge, {
        candidateText: args.candidateText,
        intendedTakeaway: args.intendedTakeaway,
        personaCard: args.personaCard,
        ...(args.strictness !== undefined ? { strictness: args.strictness } : {}),
      }),
    ),
  )
  return { pass: verdicts.every((v) => v.carriesTakeaway), verdicts }
}
