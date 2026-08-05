import { describe, expect, it } from 'vitest'
import { fromCounts } from '../src/distribution/frequency.js'
import { parseAudienceModel } from '../src/audience/schema.js'
import { mergeAudiences } from '../src/audience/compose.js'
import { routeTerm } from '../src/channels/routing.js'
import { foldReport } from '../src/folds/quanta.js'
import { buildPlan } from '../src/plan/plan.js'
import { scanBanned, scanFrozen } from '../src/rephrase/rephrase.js'
import { legibilityDelta } from '../src/verify/legibility.js'
import peParner from '../src/audience/presets/pe-partner.json' with { type: 'json' }
import ambientPreset from '../src/audience/presets/ambient-english.json' with { type: 'json' }

// A miniature ambient table at realistic corpus scale (~1e9 total tokens):
// common English words frequent, register jargon absent. Words from both the
// source sentence and the expected rephrase are included as "common" except
// the deliberate offenders (classifier, distributional, populace).
const COMMON_WORDS =
  'the a of to and in is are will need needs when that this not people system profile enough change changes preferences customer base performance decay attributable observed inputs outputs reactions also it with communicates shift ai model sorts cases periodic re-training training drifts or one-and-done'
    .split(' ')
const AMBIENT = fromCounts(
  Object.fromEntries(COMMON_WORDS.map((w) => [w, Math.round(900_000_000 / COMMON_WORDS.length)])),
)

const SOURCE =
  "The decay of the classifier's performance is attributable to distributional shift in the observed inputs, and also in the reactions to outputs of the populace it communicates with."

describe('audience presets', () => {
  it('all presets parse against the schema', () => {
    expect(() => parseAudienceModel(peParner)).not.toThrow()
    expect(() => parseAudienceModel(ambientPreset)).not.toThrow()
  })

  it('merge is vocabulary-additive and capacity-conservative', () => {
    const a = parseAudienceModel(peParner)
    const b = parseAudienceModel(ambientPreset)
    const merged = mergeAudiences('m', 'merged', [a, b])
    expect(merged.quantaPerFold).toBe(Math.min(a.quantaPerFold, b.quantaPerFold))
    expect(merged.nativeTiers.length).toBe(a.nativeTiers.length + b.nativeTiers.length)
    // channels intersect: ambient-english lacks hovertext
    expect(merged.channels).not.toContain('hovertext')
  })
})

describe('routing', () => {
  const audience = parseAudienceModel(peParner)
  it('collision terms are never hover-only', () => {
    const routed = routeTerm(
      {
        term: 'falsified',
        occurrences: 5,
        audienceZipf: -Infinity,
        ambientZipf: 2,
        standing: 'collision',
        misreadAs: 'forged',
      },
      audience,
    )
    expect(routed.treatment).toBe('substitute')
  })

  it('recurring jargon routes to hover-gloss when the surface supports it', () => {
    const routed = routeTerm(
      { term: 'quadrature', occurrences: 4, audienceZipf: -Infinity, ambientZipf: 1, standing: 'jargon' },
      audience,
    )
    expect(routed.treatment).toBe('hover-gloss')
  })

  it('incidental jargon routes to substitution', () => {
    const routed = routeTerm(
      { term: 'quadrature', occurrences: 1, audienceZipf: -Infinity, ambientZipf: 1, standing: 'jargon' },
      audience,
    )
    expect(routed.treatment).toBe('substitute')
  })
})

describe('folds', () => {
  it('counts only novel quanta and flags overload', () => {
    const para = (terms: string[]) => `Plain filler words continue here while we mention ${terms.join(' and ')}.`
    const text = [para(['aleph', 'beth', 'gimel', 'daleth', 'heth']), para(['aleph'])].join('\n\n')
    const folds = foldReport(text, new Set(['aleph', 'beth', 'gimel', 'daleth', 'heth']), {
      foldWords: 10,
      cap: 4,
    })
    expect(folds.length).toBeGreaterThan(1)
    expect(folds[0]?.novelTerms).toContain('aleph')
    expect(folds[0]?.overloaded).toBe(true)
    // second appearance of aleph is not novel
    const laterNovel = folds.slice(1).flatMap((f) => f.novelTerms)
    expect(laterNovel).not.toContain('aleph')
  })
})

describe('buildPlan on the canonical example', () => {
  const audience = parseAudienceModel(peParner)
  it('flags the register offenders with spans that match the text', () => {
    const plan = buildPlan(SOURCE, audience, AMBIENT)
    const terms = plan.findings.map((f) => f.term)
    // Possessive inherits the lemma's collision entry.
    const classifier = plan.findings.find((f) => f.term === "classifier's")
    expect(classifier?.standing).toBe('collision')
    expect(terms).toContain('distributional')
    expect(terms).toContain('populace')
    for (const f of plan.findings) {
      for (const s of f.spans) {
        expect(s.end).toBeGreaterThan(s.start)
        if (!f.term.includes(' ')) {
          expect(SOURCE.slice(s.start, s.end).toLowerCase()).toBe(f.term)
        }
      }
    }
  })
})

describe('mechanical post-checks', () => {
  it('scanBanned finds banned phrases case-insensitively', () => {
    expect(scanBanned('We Delve into synergies', ['delve'])).toEqual(['delve'])
    expect(scanBanned('Nothing to see', ['delve'])).toEqual([])
  })
  it('scanFrozen reports destroyed frozen spans', () => {
    expect(scanFrozen('kept: EXACT BYTES here', ['EXACT BYTES'])).toEqual([])
    expect(scanFrozen('paraphrased bytes', ['EXACT BYTES'])).toEqual(['EXACT BYTES'])
  })
})

describe('legibilityDelta', () => {
  const audience = parseAudienceModel(peParner)
  it('improves when the rephrase clears flagged terms', () => {
    const rephrased =
      'The AI model that sorts cases will need periodic re-training: when the customer base profile changes enough, or when people\'s preferences change, performance drifts. This is not a one-and-done.'
    const delta = legibilityDelta(SOURCE, rephrased, audience, AMBIENT)
    expect(delta.after.collisionTerms).toBeLessThanOrEqual(delta.before.collisionTerms)
    expect(delta.improved).toBe(true)
  })
})
