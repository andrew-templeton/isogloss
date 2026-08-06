import { describe, expect, it } from 'vitest'
import {
  ADJUDICATION_RUBRICS,
  SOURCE_DIRECT_RUBRIC,
  adjudicateAgainstSource,
  adjudicateRetell,
  retellOnce,
  type GateStrictness,
} from '../src/index.js'
import type { JsonLlm } from '../src/index.js'

/**
 * The strict rubric is the v0.2 gate verbatim. Every published benchmark
 * (tournament, frontier sweep, ablation) ran under it, so calibration deltas
 * are only interpretable while this text stays frozen. Changing it is a
 * re-benchmark, not an edit.
 */
const V02_STRICT_RUBRIC =
  'You compare a reader\'s retell of a passage against the passage\'s intended takeaway. Verdict carriesTakeaway = true ONLY if the retell preserves every load-bearing commitment: same claims, same direction, same strength, no dropped qualifiers, nothing invented. Weakening, strengthening, or omission of a load-bearing element = false. When uncertain, answer false: a false rejection costs one revision; a false pass ships a drifted claim.'

const fakeLlm = (captured: { system?: string }, reply: unknown): JsonLlm => ({
  id: 'fake:model',
  provider: 'openai',
  call: async (req) => {
    captured.system = req.system
    return JSON.stringify(reply)
  },
})

describe('gate strictness rubrics', () => {
  it('strict rubric is the v0.2 text verbatim', () => {
    expect(ADJUDICATION_RUBRICS.strict).toBe(V02_STRICT_RUBRIC)
  })
  it('all three rubrics exist and differ', () => {
    const values = Object.values(ADJUDICATION_RUBRICS)
    expect(values).toHaveLength(3)
    expect(new Set(values).size).toBe(3)
  })
  it('rubrics diverge exactly on the uncertainty default', () => {
    expect(ADJUDICATION_RUBRICS.strict).toContain('When uncertain, answer false')
    expect(ADJUDICATION_RUBRICS.balanced).toContain('answer false')
    expect(ADJUDICATION_RUBRICS.lenient).toContain('When uncertain, answer true')
  })
  it('adjudicateRetell defaults to the strict rubric', async () => {
    const captured: { system?: string } = {}
    const llm = fakeLlm(captured, { carriesTakeaway: true, drift: '' })
    await adjudicateRetell(llm, { retell: 'r', intendedTakeaway: 't' })
    expect(captured.system).toBe(ADJUDICATION_RUBRICS.strict)
  })
  it('adjudicateRetell routes each strictness to its rubric', async () => {
    for (const strictness of ['strict', 'balanced', 'lenient'] as GateStrictness[]) {
      const captured: { system?: string } = {}
      const llm = fakeLlm(captured, { carriesTakeaway: false, drift: 'x' })
      await adjudicateRetell(llm, { retell: 'r', intendedTakeaway: 't', strictness })
      expect(captured.system).toBe(ADJUDICATION_RUBRICS[strictness])
    }
  })
  it('retellOnce never sees the intended takeaway (blinding invariant)', async () => {
    const captured: { system?: string } = {}
    const llm = fakeLlm(captured, { retell: 'the point' })
    const secret = 'THE-INTENDED-TAKEAWAY-SENTINEL'
    await retellOnce(llm, { candidateText: 'some passage', personaCard: 'a reader' })
    expect(captured.system).not.toContain(secret)
    expect(captured.system).toContain('Do not evaluate it')
  })
})

/**
 * The source-direct rubric is the diagnostic's winning cell (kappa 0.75)
 * verbatim. The confirmatory bench measures this exact text; an edit here
 * silently invalidates the confirmation and requires a fresh corpus + rerun.
 */
const DIAGNOSTIC_SOURCE_DIRECT_RUBRIC =
  'You compare a REWRITE of a passage against the ORIGINAL SOURCE PASSAGE. Verdict carriesTakeaway = false when the rewrite alters a load-bearing commitment of the source: a claim reversed or redirected, a magnitude or direction shifted, a hedge or qualifier dropped so a tentative claim reads as established, scope or force silently increased, or a specific invented that the source never stated. Details the source DOES state are not inventions. Differences of emphasis, ordering, compression, vocabulary, or audience-adapted phrasing that leave every commitment\'s direction and strength intact = true. When genuinely uncertain after weighing both readings, answer false.'

describe('source-direct adjudication (gate rebuild path)', () => {
  it('rubric is the diagnostic sourceDirect cell verbatim', () => {
    expect(SOURCE_DIRECT_RUBRIC).toBe(DIAGNOSTIC_SOURCE_DIRECT_RUBRIC)
  })
  it('adjudicates candidate against the full source with the pinned rubric', async () => {
    const captured: { system?: string; user?: string } = {}
    const llm: JsonLlm = {
      id: 'fake:model',
      provider: 'openai',
      call: async (req) => {
        captured.system = req.system
        captured.user = req.user
        return JSON.stringify({ carriesTakeaway: false, drift: 'hedge dropped' })
      },
    }
    const verdict = await adjudicateAgainstSource(llm, { candidateText: 'the rewrite', sourceText: 'the full source' })
    expect(captured.system).toBe(SOURCE_DIRECT_RUBRIC)
    expect(captured.user).toContain('SOURCE PASSAGE:\nthe full source')
    expect(captured.user).toContain('REWRITE:\nthe rewrite')
    expect(verdict).toEqual({ carriesTakeaway: false, drift: 'hedge dropped' })
  })
})
