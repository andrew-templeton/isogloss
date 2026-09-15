import { describe, expect, it } from 'vitest'
import {
  assessReaderStudy, prepareReaderPacket, registerReaderStudy, studyDigest,
  validateReaderResponse, type ReaderAnswerKey, type ReaderCase, type ReaderPacket,
  type ReaderResponse, type ReaderStudyProtocol,
} from '../src/study/reader.js'

const identity = { protocol: 'test/v1', implementationDigest: 'a'.repeat(64), configurationDigest: 'b'.repeat(64), scopeDigest: 'c'.repeat(64) }
const protocol = (overrides: Partial<ReaderStudyProtocol> = {}): ReaderStudyProtocol => ({
  schemaVersion: 1, id: 'review-budget', version: '1', mode: 'exploratory',
  audience: { id: 'budget-reviewer', background: 'Business case reader', eligibility: ['I review budgets.'] },
  scope: 'Two budget decisions', samplingFrame: 'Frozen two-case pilot', recruitment: 'Invited eligible readers',
  plannedParticipants: 1, plannedCases: 2, unitOfIndependence: 'participant', alpha: 0.05,
  criteria: { minimumComprehensionGain: 0.1, minimumPreferenceGain: 0.1, maximumCandidateFidelityFailure: 0.1 },
  decisionCosts: { unit: 'decision-points', incorrectTaskAnswer: 10, fidelityFailure: 50, readerSecond: 0.1 },
  baseline: { label: 'PRIVATE-BASELINE', identity, generationCost: { calls: 2 } },
  candidate: { label: 'PRIVATE-CANDIDATE', identity: { ...identity, configurationDigest: 'd'.repeat(64) }, generationCost: { calls: 4 } },
  exclusions: ['Incomplete records remain incomplete.'], ...overrides,
})
const cases = (): ReaderCase[] => [1, 2].map(n => ({
  id: `source-${n}`, instruction: 'Decide the budget.', source: `The fee is ${n * 20} and setup is 5. Approval is conditional.`,
  baseline: `Pay ${n * 20 + 5}, conditional on approval.`, candidate: `The total is ${n * 20 + 5}; approval is required.`,
  labelProvenance: { kind: 'operator-authored', description: 'Source arithmetic and explicit conditional wording.', reviewedBeforeCollection: true },
  tasks: [
    { id: 'total', kind: 'number', prompt: 'Total?', unit: 'USD', answer: n * 20 + 5, absoluteTolerance: 0, sourceRationale: 'PRIVATE-ANSWER-RATIONALE' },
    { id: 'condition', kind: 'choice', prompt: 'Can we pay without approval?', choices: ['yes', 'no'], answer: 'no', sourceRationale: 'Source requires approval.' },
  ],
  commitments: [{ id: 'approval', statement: 'Approval is required.', baseline: 'preserved', candidate: 'preserved', sourceRationale: 'Exact condition.' }],
}))
const use = { priorAnalyses: 0, adaptedUsingTheseCases: false, independentParticipants: true, registrationRecordedBeforeCollection: true, labelsReviewedBeforeCollection: true }
function returned(packet: ReaderPacket, answerKey: ReaderAnswerKey, participantId = 'reader-1'): ReaderResponse {
  return {
    schemaVersion: 1, packetId: packet.id, packetDigest: packet.digest,
    participant: { id: participantId, kind: 'human', background: 'Budget operator', eligibility: [true], previouslySawMaterials: false },
    firstExposure: packet.trials.map(t => {
      const m = answerKey.mappings.find(m => m.trialId === t.id)!
      const c = answerKey.registration.cases.find(c => c.id === m.caseId)!
      const right = m[t.first] === 'candidate'
      const total = c.tasks.find(q => q.kind === 'number')!
      return { trialId: t.id, side: t.first,
        answers: { total: { value: Number(total.answer) + (right ? 0 : 1), unit: 'USD' }, condition: right ? 'no' : 'yes' },
        elapsedSeconds: right ? 10 : 20, effort: right ? 2 : 6,
      }
    }),
    comparisons: packet.trials.map(t => ({ trialId: t.id,
      preference: answerKey.mappings.find(m => m.trialId === t.id)!.A === 'candidate' ? 'A' : 'B',
      fidelity: { approval: { A: 'preserved', B: 'preserved' } }, elapsedSeconds: 20,
    })),
    additionalCost: { minutes: 3, honorarium_USD: 5 },
  }
}
const setup = (overrides: Partial<ReaderStudyProtocol> = {}) => {
  const registration = registerReaderStudy(protocol(overrides), cases())
  const { packet, answerKey } = prepareReaderPacket(registration)
  return { registration, packet, answerKey, response: returned(packet, answerKey) }
}

describe('reader study protocol', () => {
  it('rejects cyclic, sparse, accessor and non-JSON identity inputs without invoking getters', () => {
    const cycle: Record<string, unknown> = {}
    cycle['self'] = cycle
    const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('getter executed') } })
    expect(() => studyDigest(cycle)).toThrow('Cyclic')
    expect(() => studyDigest(new Array(2))).toThrow('Sparse')
    expect(() => studyDigest(getter)).toThrow('accessors')
    expect(() => studyDigest({ [Symbol('hidden')]: 'value' })).toThrow('symbols')
    expect(() => studyDigest({ bad: Infinity })).toThrow('finite JSON')
    expect(studyDigest({ a: 1, b: 2 })).toBe(studyDigest({ b: 2, a: 1 }))
  })
  it('keeps private labels, task keys and identities out of the participant packet', () => {
    const { packet, answerKey } = setup()
    const publicText = JSON.stringify(packet)
    expect(publicText).not.toContain('PRIVATE-')
    expect(publicText).not.toContain('sourceRationale')
    expect(publicText).not.toContain('configurationDigest')
    expect(publicText).not.toContain('"answer":')
    expect(JSON.stringify(answerKey)).toContain('PRIVATE-ANSWER-RATIONALE')
    const arms = packet.trials.map(t => answerKey.mappings.find(m => m.trialId === t.id)![t.first])
    expect(arms.sort()).toEqual(['baseline', 'candidate'])
  })

  it('binds policy, scope and semantic configuration changes to a new registration digest', () => {
    const original = setup()
    const changed = structuredClone(original.registration)
    changed.protocol.candidate.identity.configurationDigest = 'e'.repeat(64)
    expect(() => prepareReaderPacket(changed)).toThrow('digest mismatch')
    const changedScope = registerReaderStudy(protocol({ scope: 'Different task population' }), cases())
    expect(changedScope.digest).not.toBe(original.registration.digest)
  })

  it('optionally records exact host evaluator and composition identities without rewriting old registrations', () => {
    const original = setup()
    expect(() => prepareReaderPacket(original.registration)).not.toThrow()
    expect(original.registration.protocol.candidate.identity).not.toHaveProperty('qualitySgd')
    const p = protocol()
    p.candidate.identity.qualitySgd = {
      hostVersion: '2.0.0-dev.test', assertionProtocol: 'quality-sgd.assertion/v1',
      evaluatorDigests: ['e'.repeat(64)], compositionDigest: 'f'.repeat(64),
    }
    const next = registerReaderStudy(p, cases())
    expect(next.protocol.candidate.identity.qualitySgd?.compositionDigest).toBe('f'.repeat(64))
    const tampered = structuredClone(next)
    tampered.protocol.candidate.identity.qualitySgd!.evaluatorDigests[0] = '0'.repeat(64)
    expect(() => prepareReaderPacket(tampered)).toThrow('digest mismatch')
  })

  it('rejects impossible fixed plans, ambiguous choices and duplicate case IDs', () => {
    expect(() => registerReaderStudy(protocol({ plannedCases: 3 }), cases())).toThrow()
    expect(() => registerReaderStudy(protocol(), [cases()[0], cases()[0]])).toThrow('Duplicate case')
    const invalid = cases()
    invalid[0]!.tasks[1] = { ...invalid[0]!.tasks[1]!, kind: 'choice', choices: ['yes', 'yes'], answer: 'yes' } as ReaderCase['tasks'][number]
    expect(() => registerReaderStudy(protocol(), invalid)).toThrow()
  })

  it('snapshots source and protocol instead of following subsequent caller mutations', () => {
    const p = protocol()
    const source = cases()
    const registration = registerReaderStudy(p, source)
    p.candidate.label = 'changed'
    source[0]!.source = 'changed'
    expect(registration.protocol.candidate.label).toBe('PRIVATE-CANDIDATE')
    expect(registration.cases[0]!.source).not.toBe('changed')
    expect(() => prepareReaderPacket(registration)).not.toThrow()
  })

  it('rejects changed public content, a key from another packet, or an invalid rehashed mapping', () => {
    const x = setup()
    x.packet.trials[0]!.A = 'Tampered content'
    expect(() => validateReaderResponse(x.packet, x.answerKey, x.response)).toThrow('Packet digest')
    const y = setup()
    const other = prepareReaderPacket(y.registration)
    expect(() => validateReaderResponse(y.packet, other.answerKey, y.response)).toThrow('do not match')
    y.answerKey.mappings[0]!.A = y.answerKey.mappings[0]!.B
    const { digest: _old, ...unsigned } = y.answerKey
    y.answerKey.digest = studyDigest(unsigned)
    expect(() => validateReaderResponse(y.packet, y.answerKey, y.response)).toThrow('Invalid condition')
  })
})

describe('reader evidence ingestion and assessment', () => {
  it('scores first-exposure comprehension, source checks, preference and declared costs separately', () => {
    const x = setup()
    const report = assessReaderStudy(x.registration, [x], use)
    expect(report.status).toBe('exploratory-only')
    expect(report.bounds).toBeNull()
    expect(report.observed).toMatchObject({ baselineAccuracy: 0, candidateAccuracy: 1, comprehensionGain: 1,
      preferenceGain: 1, candidateFidelityFailure: 0, baselineSeconds: 20, candidateSeconds: 10,
      baselineUtility: -12, candidateUtility: -1 })
    expect(report.collectionCost).toEqual({ minutes: 3, honorarium_USD: 5 })
    expect(report.generationCost).toEqual({ baseline: { calls: 2 }, candidate: { calls: 4 } })
  })

  it('does not turn many task answers from one reader into a strong confidence claim', () => {
    const x = setup({ mode: 'confirmatory' })
    const report = assessReaderStudy(x.registration, [x], use)
    expect(report.status).toBe('does-not-meet-registered-criteria')
    expect(report.bounds?.comprehensionGainLower).toBe(-1)
    expect(report.bounds?.candidateFidelityFailureUpper).toBe(1)
    expect(report.eligibleParticipants).toBe(1)
  })

  it('checks all three registered bounds at the independent participant count', () => {
    // Generated ballots exercise statistics only; these test objects are not study evidence.
    const registration = registerReaderStudy(protocol({ plannedParticipants: 300, mode: 'confirmatory' }), cases())
    const sessions = Array.from({ length: 300 }, (_, i) => {
      const s = prepareReaderPacket(registration)
      return { ...s, response: returned(s.packet, s.answerKey, `synthetic-${i}`) }
    })
    const result = assessReaderStudy(registration, sessions, use)
    expect(result.status).toBe('meets-registered-criteria')
    expect(result.bounds?.candidateFidelityFailureUpper).toBeCloseTo(Math.sqrt(Math.log(60) / 600), 12)
    expect(result.bounds?.comprehensionGainLower).toBeCloseTo(1 - 2 * Math.sqrt(Math.log(60) / 600), 12)
    expect(result.collectionCost['honorarium_USD']).toBe(1500)
  })

  it('cannot qualify a model actor, ineligible reader, repeated reader or prior-exposed participant', () => {
    for (const patch of [{ kind: 'model' }, { kind: 'test' }, { eligibility: [false] }, { previouslySawMaterials: true }] as const) {
      const x = setup({ mode: 'confirmatory' })
      Object.assign(x.response.participant, patch)
      const report = assessReaderStudy(x.registration, [x], use)
      expect(report.status).toBe('insufficient-evidence')
      expect(report.eligibleParticipants).toBe(0)
      expect(report.bounds).toBeNull()
    }
    const x = setup({ plannedParticipants: 2 })
    const second = prepareReaderPacket(x.registration)
    expect(() => assessReaderStudy(x.registration, [x, { ...second, response: returned(second.packet, second.answerKey) }], use)).toThrow('Duplicate participant')
  })

  it('rejects packet replay, cross-study responses, duplicate trials and unknown answers', () => {
    const x = setup({ plannedParticipants: 2 })
    expect(() => assessReaderStudy(x.registration, [x, x], use)).toThrow('Packet replayed')
    const y = setup()
    expect(() => validateReaderResponse(x.packet, x.answerKey, y.response)).toThrow('another packet')
    x.response.firstExposure.push(x.response.firstExposure[0]!)
    expect(() => validateReaderResponse(x.packet, x.answerKey, x.response)).toThrow('Duplicate response')
    const z = setup()
    z.response.firstExposure[0]!.answers['unknown'] = 'yes'
    expect(() => validateReaderResponse(z.packet, z.answerKey, z.response)).toThrow('Unknown task')
  })

  it('rejects wrong first condition, incorrect units, nonfinite numbers and malformed fidelity votes', () => {
    const x = setup()
    x.response.firstExposure[0]!.side = x.response.firstExposure[0]!.side === 'A' ? 'B' : 'A'
    expect(() => validateReaderResponse(x.packet, x.answerKey, x.response)).toThrow('wrong condition')
    const y = setup()
    y.response.firstExposure[0]!.answers['total'] = { value: 25, unit: 'thousands of USD' }
    expect(() => validateReaderResponse(y.packet, y.answerKey, y.response)).toThrow('type or unit')
    y.response.firstExposure[0]!.answers['total'] = { value: Infinity, unit: 'USD' }
    expect(() => validateReaderResponse(y.packet, y.answerKey, y.response)).toThrow()
    const z = setup()
    z.response.comparisons[0]!.fidelity['extra'] = { A: 'preserved', B: 'preserved' }
    expect(() => validateReaderResponse(z.packet, z.answerKey, z.response)).toThrow('Unknown fidelity')
  })

  it('keeps missing participants, missing questions and abstentions visible and blocks qualification', () => {
    const x = setup({ plannedParticipants: 2, mode: 'confirmatory' })
    delete x.response.firstExposure[0]!.answers['total']
    x.response.comparisons[0]!.preference = 'cannot-judge'
    const report = assessReaderStudy(x.registration, [x], use)
    expect(report.status).toBe('insufficient-evidence')
    expect(report.missingParticipants).toBe(1)
    expect(report.participantRows[0]).toMatchObject({ missing: 1, cannotJudge: 1 })
    expect(report.bounds).toBeNull()
  })

  it('does not substitute reference agreement for observed fidelity or preferences', () => {
    const x = setup()
    x.response.comparisons.forEach(c => { c.preference = 'tie'; c.fidelity['approval'] = { A: 'changed-or-missing', B: 'changed-or-missing' } })
    const report = assessReaderStudy(x.registration, [x], use)
    expect(report.observed.preferenceGain).toBe(0)
    expect(report.observed.candidateFidelityFailure).toBe(1)
    expect(report.participantRows[0]!.candidateFidelityJudgeError).toBe(1)
  })

  it('blocks confirmatory status after adaptation, repeated analysis, dependence or missing label review', () => {
    for (const patch of [{ priorAnalyses: 1 }, { adaptedUsingTheseCases: true }, { independentParticipants: false },
      { labelsReviewedBeforeCollection: false }, { registrationRecordedBeforeCollection: false }]) {
      const x = setup({ mode: 'confirmatory' })
      expect(assessReaderStudy(x.registration, [x], { ...use, ...patch }).status).toBe('exploratory-only')
    }
    const c = cases()
    c[0]!.labelProvenance.kind = 'model-authored'
    const registration = registerReaderStudy(protocol({ mode: 'confirmatory' }), c)
    const s = prepareReaderPacket(registration)
    expect(assessReaderStudy(registration, [{ ...s, response: returned(s.packet, s.answerKey) }], use).status).toBe('exploratory-only')
  })

  it('has stable evidence identity regardless of session order and never pools repeated readers', () => {
    const x = setup({ plannedParticipants: 2 })
    const s = prepareReaderPacket(x.registration)
    const y = { ...s, response: returned(s.packet, s.answerKey, 'reader-2') }
    const forward = assessReaderStudy(x.registration, [x, y], use)
    const reverse = assessReaderStudy(x.registration, [y, x], use)
    expect(forward.evidenceDigest).toBe(reverse.evidenceDigest)
    expect(forward.receivedParticipants).toBe(2)
    expect(forward.observed.comprehensionGain).toBe(1)
  })
})
