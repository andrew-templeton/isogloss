import { describe, expect, it } from 'vitest'
import { parseAudienceModel, type AudienceModel } from '../src/audience/schema.js'
import {
  routeConcept,
  isDiagramTreatment,
  FIGURE_KINDS,
  DEFAULT_FOREIGN_ABOVE,
} from '../src/channels/routing.js'
import { foldReport } from '../src/folds/quanta.js'
import { buildRephrasePrompt, diagramPlacements, DiagramSpecSchema } from '../src/rephrase/rephrase.js'
import { manifoldPlanLines, conceptFindings, diagramConcepts } from '../src/manifold/manifold.js'
import type { ManifoldReport } from '../src/manifold/manifold.js'
import type { RewritePlan } from '../src/plan/plan.js'
import generalExec from '../src/audience/presets/general-exec.json' with { type: 'json' }
import softwareEngineer from '../src/audience/presets/software-engineer.json' with { type: 'json' }
import peParner from '../src/audience/presets/pe-partner.json' with { type: 'json' }

const withChannels = (base: AudienceModel, channels: AudienceModel['channels']): AudienceModel => ({
  ...base,
  channels,
})

// Both fixtures sit outside the MEASURED equivalence band, not merely either
// side of the shipped constant. `bench/results/concept-equivalence.json` picks
// 0.2405-0.2657 cosine per leave-one-block-out fold, i.e. residual
// 0.7343-0.7595. FOREIGN at 0.85 residual is below every fold's similarity cut
// (the geometry says: not the same concept); NEAR at 0.31 is far above it. A
// fixture parked just inside the band would make these tests assert the cut's
// exact position rather than the routing behaviour, and would silently invert
// the next time the cut is re-measured.
const FOREIGN = {
  concept: 'posterior recalibration',
  nearestOwnedConcept: 'forecast',
  residual: 0.85,
  loadBearing: false,
}
const NEAR = {
  concept: 'distributional shift',
  nearestOwnedConcept: 'customer mix',
  residual: 0.31,
  loadBearing: false,
}

describe('concept routing', () => {
  const exec = parseAudienceModel(generalExec)

  it('pins the foreign-concept cut inside the measured equivalence band', () => {
    // Regression pin, same discipline as the gate's winning-rubric pin. The
    // four leave-one-block-out folds in bench/results/concept-equivalence.json
    // choose 0.2405 / 0.2657 / 0.2619 / 0.2410 cosine; as residual that is
    // [0.7343, 0.7595]. Any edit that moves this constant outside the band it
    // was derived from should have to explain itself here first.
    expect(DEFAULT_FOREIGN_ABOVE).toBeGreaterThanOrEqual(1 - 0.2657)
    expect(DEFAULT_FOREIGN_ABOVE).toBeLessThanOrEqual(1 - 0.2405)
  })

  it('routes near-manifold concepts to substitute, naming the owned concept as the target', () => {
    const routed = routeConcept(NEAR, exec)
    expect(routed.standing).toBe('near')
    expect(routed.treatment).toBe('substitute')
    expect(routed.rationale).toContain('customer mix')
  })

  it('routes a foreign concept to a diagram when the surface supports mid-prose figures', () => {
    const routed = routeConcept(FOREIGN, withChannels(exec, ['plaintext', 'mid-prose-viz']))
    expect(routed.standing).toBe('foreign')
    expect(routed.treatment).toBe('diagram')
  })

  it('falls back to prose introduction when the surface supports no figure channel', () => {
    const routed = routeConcept(FOREIGN, withChannels(exec, ['plaintext', 'hovertext', 'link-out']))
    expect(routed.treatment).toBe('introduce-then-use')
  })

  it('allows a hover figure for a non-load-bearing foreign concept', () => {
    const routed = routeConcept(FOREIGN, withChannels(exec, ['plaintext', 'hover-viz']))
    expect(routed.treatment).toBe('hover-diagram')
  })

  it('never leaves a LOAD-BEARING foreign concept to a hover: opting out must not break the argument', () => {
    const routed = routeConcept(
      { ...FOREIGN, loadBearing: true },
      withChannels(exec, ['plaintext', 'hover-viz']),
    )
    expect(routed.treatment).toBe('introduce-then-use')
    expect(isDiagramTreatment(routed.treatment)).toBe(false)
  })

  it('prefers mid-prose over hover when both channels exist', () => {
    const routed = routeConcept(FOREIGN, parseAudienceModel(softwareEngineer))
    expect(routed.treatment).toBe('diagram')
  })

  it('respects a caller-supplied foreign threshold', () => {
    expect(routeConcept(NEAR, withChannels(exec, ['mid-prose-viz']), { foreignAbove: 0.2 }).treatment).toBe(
      'diagram',
    )
    expect(routeConcept(FOREIGN, withChannels(exec, ['mid-prose-viz']), { foreignAbove: 0.9 }).treatment).toBe(
      'substitute',
    )
  })
})

describe('manifold plan rendering', () => {
  const report: ManifoldReport = {
    mappings: [
      { concept: FOREIGN.concept, nearestAudienceConcept: 'forecast', similarity: 0.15, residual: 0.85, weight: 1 },
      { concept: NEAR.concept, nearestAudienceConcept: 'customer mix', similarity: 0.69, residual: 0.31, weight: 1 },
    ],
    weightedResidual: 0.58,
    audienceConceptCount: 12,
  }

  it('reproduces the pre-diagram wording byte-for-byte when no audience is passed', () => {
    // Load-bearing for reproducibility: every measurement taken before the
    // diagram layer existed used this exact prompt text.
    const lines = manifoldPlanLines(report)
    expect(lines[0]).toBe(
      '- concept "posterior recalibration" is foreign to this audience (residual 0.85); introduce it via its nearest owned concept "forecast" before relying on it',
    )
    expect(lines[1]).toBe(
      '- concept "distributional shift" maps onto owned concept "customer mix" (residual 0.31); prefer phrasing anchored there',
    )
  })

  it('emits treatment-routed lines when an audience is passed', () => {
    const lines = manifoldPlanLines(report, {
      audience: withChannels(parseAudienceModel(generalExec), ['plaintext', 'mid-prose-viz']),
    })
    expect(lines[0]).toContain('-> diagram')
    expect(lines[1]).toContain('-> substitute')
  })

  it('marks load-bearing concepts from the extractor', () => {
    const findings = conceptFindings(report, { loadBearing: new Set([FOREIGN.concept]) })
    expect(findings[0]?.loadBearing).toBe(true)
    expect(findings[1]?.loadBearing).toBe(false)
  })

  it('diagramConcepts returns only the figure-routed concepts', () => {
    const wanted = diagramConcepts(report, parseAudienceModel(peParner))
    expect(wanted.map((c) => c.concept)).toEqual([FOREIGN.concept])
  })
})

describe('fold accounting with diagram credit', () => {
  // Two paragraphs, one fold. Five novel terms plus two numbers = 7 quanta
  // against a cap of 4.
  const TEXT = [
    'The gate uses entropy and calibration to decide, with a 65% floor and a 0.8 target.',
    '',
    'Annotator drift and sigmoid saturation both matter here.',
  ].join('\n')
  const NON_NATIVE = new Set(['entropy', 'calibration', 'annotator', 'sigmoid', 'saturation'])

  it('counts every novel term and number when no diagram is placed', () => {
    const folds = foldReport(TEXT, NON_NATIVE, { foldWords: 400, cap: 4 })
    expect(folds).toHaveLength(1)
    expect(folds[0]?.novelTerms).toHaveLength(5)
    expect(folds[0]?.figures).toEqual(['65%', '0.8'])
    expect(folds[0]?.quanta).toBe(7)
    expect(folds[0]?.overloaded).toBe(true)
    expect(folds[0]?.diagrams).toEqual([])
  })

  it('collapses absorbed material into the diagram\'s single quantum, clearing the overload', () => {
    const folds = foldReport(TEXT, NON_NATIVE, {
      foldWords: 400,
      cap: 4,
      diagrams: [
        { id: 'fig-1', at: 10, absorbs: ['entropy', 'calibration', 'annotator', 'sigmoid', '65%'] },
      ],
    })
    // 5 absorbed, so 'saturation' + '0.8' remain, plus 1 for the figure = 3.
    expect([...(folds[0]?.absorbed ?? [])].sort()).toEqual([
      '65%',
      'annotator',
      'calibration',
      'entropy',
      'sigmoid',
    ])
    expect(folds[0]?.novelTerms).toEqual(['saturation'])
    expect(folds[0]?.figures).toEqual(['0.8'])
    expect(folds[0]?.diagrams).toEqual(['fig-1'])
    expect(folds[0]?.quanta).toBe(3)
    expect(folds[0]?.overloaded).toBe(false)
  })

  it('charges the figure itself a quantum, so a figure absorbing nothing makes the fold worse', () => {
    const folds = foldReport(TEXT, NON_NATIVE, {
      foldWords: 400,
      cap: 4,
      diagrams: [{ id: 'fig-empty', at: 10, absorbs: [] }],
    })
    expect(folds[0]?.quanta).toBe(8)
  })

  it('does not credit a diagram for material outside its own fold', () => {
    const twoFolds = [
      'Entropy appears here in the first screenful of the document body text.',
      '',
      'Sigmoid appears only later, well past the fold boundary that splits these.',
    ].join('\n')
    const folds = foldReport(twoFolds, new Set(['entropy', 'sigmoid']), {
      foldWords: 12,
      cap: 4,
      // Placed in fold 0, but tries to absorb a term whose first use is in fold 1.
      diagrams: [{ id: 'fig-1', at: 0, absorbs: ['entropy', 'sigmoid'] }],
    })
    expect(folds.length).toBeGreaterThan(1)
    expect(folds[0]?.absorbed).toEqual(['entropy'])
    expect(folds[1]?.novelTerms).toEqual(['sigmoid'])
    expect(folds[1]?.diagrams).toEqual([])
  })

  it('treats an absorbed term as introduced, so a later bare use stays free', () => {
    const repeated = ['Entropy is the measure used at the start of the passage here.', '', 'Entropy again later on.'].join(
      '\n',
    )
    const folds = foldReport(repeated, new Set(['entropy']), {
      foldWords: 11,
      cap: 4,
      diagrams: [{ id: 'fig-1', at: 0, absorbs: ['entropy'] }],
    })
    expect(folds[0]?.absorbed).toEqual(['entropy'])
    expect(folds[1]?.novelTerms).toEqual([])
  })
})

describe('rephrase prompt gating', () => {
  const PLAN: RewritePlan = {
    audienceId: 'general-exec',
    frontier: 0.5,
    findings: [],
    folds: [],
    overloadedFolds: 0,
    nonNativeRate: 0,
  }
  const exec = parseAudienceModel(generalExec)

  it('is byte-identical to the pre-diagram prompt when no figure plan is supplied', () => {
    const withoutOpt = buildRephrasePrompt('source text', PLAN, exec)
    const withEmpty = buildRephrasePrompt('source text', PLAN, exec, { diagramPlan: [] })
    expect(withEmpty).toEqual(withoutOpt)
    expect(withoutOpt.system).not.toContain('FIGURES')
    expect(withoutOpt.user).not.toContain('FIGURE PLAN')
  })

  it('adds figure rules and the figure plan only when concepts are routed to one', () => {
    const routed = routeConcept(FOREIGN, withChannels(exec, ['plaintext', 'mid-prose-viz']))
    const prompt = buildRephrasePrompt('source text', PLAN, exec, { diagramPlan: [routed] })
    expect(prompt.system).toContain('FIGURES')
    expect(prompt.system).toContain(FIGURE_KINDS.join(', '))
    expect(prompt.user).toContain('FIGURE PLAN')
    expect(prompt.user).toContain('posterior recalibration')
  })

  it('marks load-bearing concepts in the figure plan', () => {
    const routed = routeConcept(
      { ...FOREIGN, loadBearing: true },
      withChannels(exec, ['plaintext', 'mid-prose-viz']),
    )
    const prompt = buildRephrasePrompt('source text', PLAN, exec, { diagramPlan: [routed] })
    expect(prompt.user).toContain('LOAD-BEARING')
  })
})

describe('figure spec placement', () => {
  const spec = {
    id: 'fig-1',
    kind: 'threshold' as const,
    concept: 'posterior recalibration',
    mustShow: 'the cut point and what happens either side of it',
    absorbs: ['65%'],
    placeAfter: 'the model is re-tuned.',
    altText: 'Below the floor the model is re-tuned; above it, left alone.',
  }

  it('accepts a well-formed spec', () => {
    expect(DiagramSpecSchema.safeParse(spec).success).toBe(true)
  })

  it('rejects a figure kind outside the closed menu', () => {
    expect(DiagramSpecSchema.safeParse({ ...spec, kind: 'infographic' }).success).toBe(false)
  })

  it('anchors the placement immediately after its anchor phrase', () => {
    const text = `Intro sentence. ${spec.placeAfter} Then more prose.`
    const placed = diagramPlacements(text, [spec])
    expect(placed).toHaveLength(1)
    expect(text.slice(0, placed[0]?.at)).toMatch(/re-tuned\.$/)
  })

  it('DROPS an unplaceable figure rather than defaulting it to offset zero', () => {
    // A figure placed at 0 would collect quanta credit in a fold the reader
    // never associates with it, flattering the report for free.
    const placed = diagramPlacements('text that lacks the anchor', [spec])
    expect(placed).toEqual([])
  })
})
