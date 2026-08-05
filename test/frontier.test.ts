import { describe, expect, it } from 'vitest'
import { fromCounts } from '../src/distribution/frequency.js'
import { parseAudienceModel } from '../src/audience/schema.js'
import { routeTerm } from '../src/channels/routing.js'
import { buildPlan } from '../src/plan/plan.js'
import { buildRephrasePrompt } from '../src/rephrase/rephrase.js'
import {
  frontierPolicy,
  resolveFrontier,
  frontierPresets,
  type FrontierPreset,
} from '../src/frontier/frontier.js'
import peParner from '../src/audience/presets/pe-partner.json' with { type: 'json' }

const COMMON_WORDS =
  'the a of to and in is are will need needs when that this not people system profile enough change changes preferences customer base performance decay attributable observed inputs outputs reactions also it with communicates shift ai model sorts cases periodic re-training training drifts or one-and-done'
    .split(' ')
const AMBIENT = fromCounts(
  Object.fromEntries(COMMON_WORDS.map((w) => [w, Math.round(900_000_000 / COMMON_WORDS.length)])),
)

const SOURCE =
  "The decay of the classifier's performance is attributable to distributional shift in the observed inputs, and also in the reactions to outputs of the populace it communicates with."

const PRESET_ORDER: readonly FrontierPreset[] = [
  'verbatim',
  'conservative',
  'balanced',
  'native',
  'immersive',
]

describe('resolveFrontier', () => {
  it('resolves presets to their lambda', () => {
    for (const p of PRESET_ORDER) expect(resolveFrontier(p)).toBe(frontierPresets[p])
  })
  it('passes numeric points through', () => {
    expect(resolveFrontier(0)).toBe(0)
    expect(resolveFrontier(0.62)).toBe(0.62)
    expect(resolveFrontier(1)).toBe(1)
  })
  it('rejects out-of-range and non-numeric points', () => {
    expect(() => resolveFrontier(-0.01)).toThrow()
    expect(() => resolveFrontier(1.01)).toThrow()
    expect(() => resolveFrontier(Number.NaN)).toThrow()
    // an unknown preset name arrives as a string; the type system blocks it,
    // but the CLI path can produce it at runtime
    expect(() => resolveFrontier('maximal' as FrontierPreset)).toThrow()
  })
})

describe('frontierPolicy', () => {
  it('collisions are included at every point', () => {
    for (const lambda of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
      expect(frontierPolicy(lambda).includeStandings.has('collision')).toBe(true)
    }
  })
  it('standing inclusion is monotone in lambda', () => {
    let prev = 0
    for (const p of PRESET_ORDER) {
      const size = frontierPolicy(p).includeStandings.size
      expect(size).toBeGreaterThanOrEqual(prev)
      prev = size
    }
    expect(frontierPolicy('verbatim').includeStandings.has('jargon')).toBe(false)
    expect(frontierPolicy('conservative').includeStandings.has('jargon')).toBe(true)
    expect(frontierPolicy('balanced').includeStandings.has('plain')).toBe(false)
    expect(frontierPolicy('native').includeStandings.has('plain')).toBe(true)
  })
  it('movement bias steps preserve -> standard -> move', () => {
    expect(frontierPolicy('verbatim').movementBias).toBe('preserve')
    expect(frontierPolicy('conservative').movementBias).toBe('preserve')
    expect(frontierPolicy('balanced').movementBias).toBe('standard')
    expect(frontierPolicy('native').movementBias).toBe('move')
    expect(frontierPolicy('immersive').movementBias).toBe('move')
  })
  it('threshold lift is zero until the native end', () => {
    expect(frontierPolicy('balanced').thresholdLift).toBe(0)
    expect(frontierPolicy('native').thresholdLift).toBe(0)
    expect(frontierPolicy('immersive').thresholdLift).toBeCloseTo(0.6)
  })
  it('native vocab injection grows with lambda', () => {
    let prev = -1
    for (const p of PRESET_ORDER) {
      const n = frontierPolicy(p).nativeVocabLimit
      expect(n).toBeGreaterThan(prev)
      prev = n
    }
  })
})

describe('movement bias changes routing', () => {
  const audience = parseAudienceModel(peParner)
  const collision = {
    term: 'falsified',
    occurrences: 5,
    audienceZipf: -Infinity,
    ambientZipf: 2,
    standing: 'collision',
    misreadAs: 'forged',
  } as const
  const recurringJargon = {
    term: 'quadrature',
    occurrences: 4,
    audienceZipf: -Infinity,
    ambientZipf: 1,
    standing: 'jargon',
  } as const
  const rarePlain = {
    term: 'promulgate',
    occurrences: 1,
    audienceZipf: -Infinity,
    ambientZipf: 4,
    standing: 'plain',
  } as const

  it('preserve keeps the author words: collisions introduced, jargon glossed', () => {
    expect(routeTerm(collision, audience, { movementBias: 'preserve' }).treatment).toBe(
      'introduce-then-use',
    )
    expect(routeTerm(recurringJargon, audience, { movementBias: 'preserve' }).treatment).toBe(
      'hover-gloss',
    )
  })
  it('standard reproduces the v0.2 default routing', () => {
    expect(routeTerm(collision, audience, { movementBias: 'standard' }).treatment).toBe(
      routeTerm(collision, audience).treatment,
    )
    expect(routeTerm(recurringJargon, audience, { movementBias: 'standard' }).treatment).toBe(
      routeTerm(recurringJargon, audience).treatment,
    )
  })
  it('move substitutes into the audience vocabulary, including audience-rare plain English', () => {
    expect(routeTerm(collision, audience, { movementBias: 'move' }).treatment).toBe('substitute')
    expect(routeTerm(recurringJargon, audience, { movementBias: 'move' }).treatment).toBe(
      'substitute',
    )
    expect(routeTerm(rarePlain, audience, { movementBias: 'move' }).treatment).toBe('substitute')
  })
  it('collisions are never routed to keep or hover-only at any bias', () => {
    for (const bias of ['preserve', 'standard', 'move'] as const) {
      const t = routeTerm(collision, audience, { movementBias: bias }).treatment
      expect(t === 'keep' || t === 'hover-gloss').toBe(false)
    }
  })
})

describe('buildPlan across the frontier', () => {
  const audience = parseAudienceModel(peParner)

  it('regression: default plan is the balanced plan and matches v0.2 behavior', () => {
    const implicit = buildPlan(SOURCE, audience, AMBIENT)
    const explicit = buildPlan(SOURCE, audience, AMBIENT, { frontier: 'balanced' })
    const numeric = buildPlan(SOURCE, audience, AMBIENT, { frontier: 0.5 })
    expect(explicit).toEqual(implicit)
    expect(numeric).toEqual(implicit)
    expect(implicit.frontier).toBe(0.5)
    // v0.2 canonical assertions still hold at the default point
    const terms = implicit.findings.map((f) => f.term)
    expect(implicit.findings.find((f) => f.term === "classifier's")?.standing).toBe('collision')
    expect(terms).toContain('distributional')
    expect(terms).toContain('populace')
    expect(implicit.findings.every((f) => f.standing !== 'plain')).toBe(true)
  })

  it('finding count is monotone non-decreasing in lambda on the canonical example', () => {
    let prev = 0
    for (const p of PRESET_ORDER) {
      const plan = buildPlan(SOURCE, audience, AMBIENT, { frontier: p })
      expect(plan.findings.length).toBeGreaterThanOrEqual(prev)
      expect(plan.frontier).toBe(frontierPresets[p])
      prev = plan.findings.length
    }
  })

  it('verbatim treats only collisions', () => {
    const plan = buildPlan(SOURCE, audience, AMBIENT, { frontier: 'verbatim' })
    expect(plan.findings.length).toBeGreaterThan(0)
    expect(plan.findings.every((f) => f.standing === 'collision')).toBe(true)
  })

  it('nonNativeRate never counts plain findings, so it is comparable across points', () => {
    const balanced = buildPlan(SOURCE, audience, AMBIENT, { frontier: 'balanced' })
    const native = buildPlan(SOURCE, audience, AMBIENT, { frontier: 'native' })
    // native adds `plain` standings to the findings but not to the rate
    expect(native.nonNativeRate).toBe(balanced.nonNativeRate)
  })
})

describe('rephrase prompt inherits the plan frontier', () => {
  const audience = parseAudienceModel(peParner)
  it('uses the plan position by default and an override when given', () => {
    const plan = buildPlan(SOURCE, audience, AMBIENT, { frontier: 'immersive' })
    const inherited = buildRephrasePrompt(SOURCE, plan, audience)
    expect(inherited.system).toContain('MOVEMENT: immersive')
    const overridden = buildRephrasePrompt(SOURCE, plan, audience, { frontier: 'verbatim' })
    expect(overridden.system).toContain('MOVEMENT: minimal')
  })
})
