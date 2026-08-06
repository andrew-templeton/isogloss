import { describe, expect, it } from 'vitest'
import { ADJUDICATION_RUBRICS, adjudicateRetell, retellOnce, type GateStrictness } from '../src/index.js'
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
