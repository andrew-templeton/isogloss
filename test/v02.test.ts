import { describe, it, expect } from 'vitest'
import { fitBradleyTerry, bootstrapAbilities } from '../src/eval/bt.js'
import { registerProbes, sweepCollisions, mapAcrossBoundary } from '../src/embeddings/collision.js'
import { cosineSimilarity, cosineDistance, type Embedder } from '../src/embeddings/embedder.js'
import { semanticLoss } from '../src/verify/semantic.js'
import { conceptManifoldReport, audienceConceptCloud, manifoldPlanLines } from '../src/manifold/manifold.js'
import { buildDirectPrompt, audienceInAFewWords } from '../src/baselines/direct.js'
import { tableFromCorpus, distinctiveTerms } from '../src/audience/fromCorpus.js'
import { buildPlan } from '../src/plan/plan.js'
import { usageLedger } from '../src/llm/adapter.js'
import { fromCounts } from '../src/distribution/frequency.js'
import { parseAudienceModel } from '../src/audience/schema.js'

const AUDIENCE = parseAudienceModel({
  id: 'test-aud',
  name: 'private-equity partner',
  description: 'test',
  personaCard: 'A PE partner.',
  nativeTiers: [{ id: 'deal', label: 'deal vocab', terms: ['ebitda', 'diligence'] }],
  collisionTerms: [{ term: 'falsified', misreadAs: 'forged' }],
  bannedPhrases: ['delve'],
  knownConcepts: ['the customer mix changes', 'a one-time purchase'],
})

/** Embedder stub: looks probe texts up in a fixed geometry. */
const stubEmbedder = (vectors: Record<string, number[]>): Embedder => ({
  id: 'stub:test',
  provider: 'openai',
  embed: (texts) =>
    Promise.resolve(
      texts.map((t) => {
        const v = vectors[t]
        if (v === undefined) throw new Error(`stub embedder has no vector for "${t}"`)
        return v
      }),
    ),
})

describe('bradley-terry fitter', () => {
  it('recovers a strict dominance ordering', () => {
    const outcomes = [
      ...Array.from({ length: 9 }, () => ({ winner: 'a', loser: 'b' })),
      { winner: 'b', loser: 'a' },
      ...Array.from({ length: 9 }, () => ({ winner: 'b', loser: 'c' })),
      { winner: 'c', loser: 'b' },
    ]
    const fit = fitBradleyTerry(outcomes)
    const a = fit.abilities.get('a') as number
    const b = fit.abilities.get('b') as number
    const c = fit.abilities.get('c') as number
    expect(a).toBeGreaterThan(b)
    expect(b).toBeGreaterThan(c)
    expect(fit.winProbability('a', 'b')).toBeGreaterThan(0.5)
    expect(fit.winProbability('c', 'a')).toBeLessThan(0.5)
  })

  it('stays finite for an undefeated method (pseudo-count prior)', () => {
    const fit = fitBradleyTerry([
      { winner: 'a', loser: 'b' },
      { winner: 'a', loser: 'b' },
    ])
    expect(Number.isFinite(fit.abilities.get('a') as number)).toBe(true)
  })

  it('bootstrap is deterministic under a fixed seed and brackets the point fit', () => {
    const outcomes = Array.from({ length: 20 }, (_, i) => ({
      winner: i % 4 === 0 ? 'b' : 'a',
      loser: i % 4 === 0 ? 'a' : 'b',
    }))
    const ci1 = bootstrapAbilities(outcomes, { resamples: 50, seed: 7 })
    const ci2 = bootstrapAbilities(outcomes, { resamples: 50, seed: 7 })
    expect(ci1.get('a')).toEqual(ci2.get('a'))
    const a = ci1.get('a')
    expect(a).toBeDefined()
    if (a !== undefined) expect(a.lo).toBeLessThanOrEqual(a.hi)
  })
})

describe('embedding collision signature', () => {
  it('builds minimal probes: register-prefixed pair plus the bare term', () => {
    expect(registerProbes('falsified', { registerA: 'lawyer', registerB: 'scientist' })).toEqual([
      'lawyer: falsified',
      'scientist: falsified',
      'falsified',
    ])
  })

  it('cosine helpers behave', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosineDistance([1, 0], [0, 1])).toBeCloseTo(1)
    expect(() => cosineSimilarity([1], [1, 2])).toThrow()
  })

  it('diff-in-diffs flags divergent register pulls, not parallel ones', async () => {
    const pair = { registerA: 'lawyer', registerB: 'scientist' }
    const anchors = ['blueprint', 'threshold', 'foundation']
    // Every bare term sits at [1,0,0]; a register "pull" is the residual
    // r_X = embed(X: t) - embed(t). Anchors + the stable term get NEARLY
    // PARALLEL pulls (+y with slight varied wobble into z); the collision
    // term's pulls are ORTHOGONAL (+y for the lawyer, +z for the scientist).
    const bare = [1, 0, 0]
    const vectors: Record<string, number[]> = {
      blueprint: bare, threshold: bare, foundation: bare, falsified: bare, 'load-bearing': bare,
      'lawyer: blueprint': [1, 0.1, 0],
      'scientist: blueprint': [1, 0.098, 0.01],
      'lawyer: threshold': [1, 0.1, 0],
      'scientist: threshold': [1, 0.095, 0.02],
      'lawyer: foundation': [1, 0.1, 0],
      'scientist: foundation': [1, 0.09, 0.03],
      'lawyer: falsified': [1, 0.1, 0],
      'scientist: falsified': [1, 0, 0.1],
      'lawyer: load-bearing': [1, 0.1, 0],
      'scientist: load-bearing': [1, 0.096, 0.015],
    }

    const sweep = await sweepCollisions(stubEmbedder(vectors), ['falsified', 'load-bearing'], pair, {
      anchors,
    })
    const falsified = sweep.scores.find((s) => s.term === 'falsified')
    const stable = sweep.scores.find((s) => s.term === 'load-bearing')
    expect(falsified).toBeDefined()
    expect(stable).toBeDefined()
    if (falsified === undefined || stable === undefined) return
    // Orthogonal pulls: DiD distance ~1 for the collision, ~0 for the stable.
    expect(falsified.didDistance).toBeGreaterThan(0.9)
    expect(stable.didDistance).toBeLessThan(0.1)
    expect(falsified.zDid).toBeGreaterThan(3)
    expect(Math.abs(stable.zDid)).toBeLessThan(2)
    // First-order magnitudes are comparable here (equal pull lengths), so
    // the asymmetry stays small for both - DiD is what separates them.
    expect(falsified.firstOrderA).toBeCloseTo(stable.firstOrderA, 3)
  })

  it('refuses to normalize against too few anchors', async () => {
    await expect(
      sweepCollisions(stubEmbedder({}), ['x'], { registerA: 'a', registerB: 'b' }, { anchors: ['one'] }),
    ).rejects.toThrow(/anchor/)
  })

  it('maps a term across the boundary to the nearest target-side vocabulary', async () => {
    const vectors: Record<string, number[]> = {
      'an ML engineer: distributional shift': [0.9, 0.1, 0],
      'the customer mix changes': [1, 0, 0],
      'seasonality': [0, 1, 0],
      'churn': [0.2, 0.9, 0],
    }
    const ranked = await mapAcrossBoundary(stubEmbedder(vectors), 'distributional shift', {
      fromRegister: 'an ML engineer',
      candidates: ['the customer mix changes', 'seasonality', 'churn'],
      limit: 2,
    })
    expect(ranked[0]?.candidate).toBe('the customer mix changes')
    expect(ranked).toHaveLength(2)
    expect(ranked[0]?.similarity ?? 0).toBeGreaterThan(ranked[1]?.similarity ?? 1)
  })

  it('defaults to raw similarity - no register prefix (the measured winner)', async () => {
    const vectors: Record<string, number[]> = {
      'distributional shift': [0.9, 0.1, 0],
      'the customer mix changes': [1, 0, 0],
      'seasonality': [0, 1, 0],
    }
    const ranked = await mapAcrossBoundary(stubEmbedder(vectors), 'distributional shift', {
      candidates: ['the customer mix changes', 'seasonality'],
    })
    expect(ranked[0]?.candidate).toBe('the customer mix changes')
  })
})

describe('semantic loss', () => {
  it('is near zero for same-meaning texts and grows with divergence', async () => {
    const vectors: Record<string, number[]> = {
      'source text': [1, 0.02, 0],
      'faithful rewrite': [1, 0.03, 0.01],
      'drifted rewrite': [0.2, 1, 0],
    }
    const e = stubEmbedder(vectors)
    const faithful = await semanticLoss(e, 'source text', 'faithful rewrite')
    const drifted = await semanticLoss(e, 'source text', 'drifted rewrite')
    expect(faithful.loss).toBeLessThan(0.01)
    expect(drifted.loss).toBeGreaterThan(0.5)
  })
})

describe('conceptual manifold', () => {
  it('maps document concepts onto the nearest audience concept with residuals', async () => {
    const vectors: Record<string, number[]> = {
      'distributional shift': [0.9, 0.1, 0],
      'quantum chromodynamics': [0, 0, 1],
      'the customer mix changes': [1, 0, 0],
      'a one-time purchase': [0, 1, 0],
      ebitda: [0.2, 0.9, 0],
      diligence: [0.1, 0.8, 0.2],
    }
    const report = await conceptManifoldReport(
      stubEmbedder(vectors),
      ['distributional shift', 'quantum chromodynamics'],
      AUDIENCE,
      { weights: [3, 1] },
    )
    const shift = report.mappings.find((m) => m.concept === 'distributional shift')
    const qcd = report.mappings.find((m) => m.concept === 'quantum chromodynamics')
    expect(shift?.nearestAudienceConcept).toBe('the customer mix changes')
    expect(shift?.residual ?? 1).toBeLessThan(0.05)
    expect(qcd?.residual ?? 0).toBeGreaterThan(0.5)
    // Weighted mean: (3*r_shift + 1*r_qcd) / 4
    const expected = (3 * (shift?.residual ?? 0) + 1 * (qcd?.residual ?? 0)) / 4
    expect(report.weightedResidual).toBeCloseTo(expected)
    const lines = manifoldPlanLines(report)
    expect(lines.some((l) => l.includes('foreign'))).toBe(true)
    expect(lines.some((l) => l.includes('maps onto'))).toBe(true)
  })

  it('audience cloud deduplicates and includes tiers + known concepts', () => {
    const cloud = audienceConceptCloud(AUDIENCE)
    expect(cloud).toContain('the customer mix changes')
    expect(cloud).toContain('ebitda')
    expect(new Set(cloud.map((c) => c.toLowerCase())).size).toBe(cloud.length)
  })
})

describe('direct forward-pass baselines', () => {
  it('basic prompt is genuinely basic: audience in a few words, no machinery', () => {
    const p = buildDirectPrompt('text', AUDIENCE, { mode: 'basic', intendedTakeaway: 'the point' })
    expect(p.system).toContain('a private-equity partner')
    expect(p.system).not.toContain('collision')
    expect(p.system).not.toContain('nativeTiers')
    expect(p.user).toContain('the point')
  })

  it('advanced prompt carries the full audience-model config', () => {
    const p = buildDirectPrompt('text', AUDIENCE, { mode: 'advanced' })
    expect(p.system).toContain('collisionTerms')
    expect(p.system).toContain('falsified')
    expect(p.system).toContain('personaCard')
    expect(p.system).toContain('quantaPerFold')
  })

  it('audienceInAFewWords articles correctly', () => {
    expect(audienceInAFewWords(AUDIENCE)).toBe('a private-equity partner')
  })
})

describe('audience from reference corpus', () => {
  it('extracts distinctive vocabulary by lift over ambient', () => {
    const corpus = tableFromCorpus([
      'the covenant terms and the covenant breach shaped the covenant negotiation',
      'covenant review covenant checklist covenant meeting covenant summary covenant',
    ])
    // Ambient: "the" is astronomically common, "covenant" rare.
    const ambient = fromCounts({ the: 500_000_000, and: 300_000_000, covenant: 20_000 })
    const distinctive = distinctiveTerms(corpus, ambient, { minCorpusZipf: 3, minLift: 0.5, limit: 10 })
    const terms = distinctive.map((d) => d.term)
    expect(terms).toContain('covenant')
    expect(terms).not.toContain('the')
  })

  it('buildPlan accepts a measured audience table: corpus-native terms stop being findings', () => {
    const text = 'The covenant waterfall governs distributions.'
    // Ambient scaled to a realistic corpus: covenant/waterfall rare.
    const ambient = fromCounts({
      the: 50_000_000_000,
      governs: 2_000_000,
      distributions: 3_000_000,
      covenant: 90_000,
      waterfall: 400_000,
    })
    const audienceTable = fromCounts({
      covenant: 5_000_000,
      waterfall: 5_000_000,
      the: 50_000_000_000,
      governs: 2_000_000,
      distributions: 40_000_000,
    })
    const bare = buildPlan(text, AUDIENCE, ambient)
    const withTable = buildPlan(text, AUDIENCE, ambient, { audienceTable })
    const bareTerms = bare.findings.map((f) => f.term)
    const tableTerms = withTable.findings.map((f) => f.term)
    expect(bareTerms).toContain('covenant')
    expect(tableTerms).not.toContain('covenant')
    expect(tableTerms).not.toContain('waterfall')
  })
})

describe('usage ledger', () => {
  it('accumulates across calls', () => {
    const l = usageLedger()
    l.onUsage({ inputTokens: 100, outputTokens: 20 })
    l.onUsage({ inputTokens: 50, outputTokens: 5 })
    expect(l.total()).toEqual({ inputTokens: 150, outputTokens: 25 })
    expect(l.calls()).toBe(2)
  })
})
