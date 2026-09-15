import { createHash, randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ReaderPresentationSchema, ReaderPresentationViewSchema, type ReaderPresentation } from './presentation.js'
export { ReaderPresentationSchema, ReaderPresentationViewSchema, presentationDigest } from './presentation.js'
export type { ReaderPresentation, ReaderPresentationView } from './presentation.js'

const text = z.string().trim().min(1)
const digestText = z.string().regex(/^[a-f0-9]{64}$/)
const side = z.enum(['A', 'B'])
const condition = z.enum(['baseline', 'candidate'])
const boundedRate = z.number().finite().min(0).max(1)
const cost = z.record(text, z.number().finite().nonnegative())
const identity = z.object({
  protocol: text, implementationDigest: digestText, configurationDigest: digestText,
  scopeDigest: digestText,
  qualitySgd: z.object({
    hostVersion: text, assertionProtocol: z.literal('quality-sgd.assertion/v1'),
    evaluatorDigests: z.array(digestText).min(1), compositionDigest: digestText,
  }).strict().optional(),
}).strict()

/** This JSON identity is recorded verbatim, never inferred from display labels. */
export const ReaderStudyProtocolSchema = z.object({
  schemaVersion: z.literal(1), id: text, version: text,
  mode: z.enum(['exploratory', 'confirmatory']),
  audience: z.object({ id: text, background: text, eligibility: z.array(text).min(1) }).strict(),
  scope: text, samplingFrame: text, recruitment: text,
  plannedParticipants: z.number().int().min(1).max(10000),
  plannedCases: z.number().int().min(1).max(1000),
  assignment: z.literal('between-participant-single-case').optional(),
  unitOfIndependence: z.literal('participant'),
  alpha: z.number().finite().gt(0).lt(1),
  criteria: z.object({
    minimumComprehensionGain: z.number().finite().min(0).max(1),
    minimumPreferenceGain: z.number().finite().min(0).max(1),
    maximumCandidateFidelityFailure: boundedRate,
  }).strict(),
  decisionCosts: z.object({
    unit: text, incorrectTaskAnswer: z.number().finite().nonnegative(),
    fidelityFailure: z.number().finite().nonnegative(),
    readerSecond: z.number().finite().nonnegative(),
  }).strict(),
  baseline: z.object({ label: text, identity, generationCost: cost }).strict(),
  candidate: z.object({ label: text, identity, generationCost: cost }).strict(),
  exclusions: z.array(text),
}).strict().superRefine((protocol, ctx) => {
  if (protocol.assignment === 'between-participant-single-case') {
    if (protocol.plannedCases !== 1 || protocol.mode !== 'exploratory' || protocol.plannedParticipants < 2 || protocol.plannedParticipants % 2 !== 0)
      ctx.addIssue({ code: 'custom', message: 'Single-case between-participant studies require exploratory mode and an even planned reader count of at least two' })
  } else if (protocol.plannedCases < 2 || protocol.plannedCases % 2 !== 0)
    ctx.addIssue({ code: 'custom', message: 'Use an even number of cases for balanced within-participant exposure' })
})

const choiceTask = z.object({
  id: text, prompt: text, kind: z.literal('choice'), choices: z.array(text).min(2),
  answer: text, sourceRationale: text,
}).strict().refine(q => new Set(q.choices).size === q.choices.length && q.choices.includes(q.answer) && !q.choices.includes('cannot-judge'),
  'Task choices must be unique, contain the answer and reserve cannot-judge for abstention')
const numericTask = z.object({
  id: text, prompt: text, kind: z.literal('number'), unit: text,
  answer: z.number().finite(), absoluteTolerance: z.number().finite().nonnegative(),
  sourceRationale: text,
}).strict()
const fidelityVerdict = z.enum(['preserved', 'changed-or-missing', 'cannot-judge'])
const commitment = z.object({
  id: text, statement: text,
  baseline: fidelityVerdict, candidate: fidelityVerdict,
  sourceRationale: text,
}).strict()
export const ReaderCaseSchema = z.object({
  id: text, instruction: text, source: text, baseline: text, candidate: text,
  presentation: z.object({ baseline: ReaderPresentationSchema, candidate: ReaderPresentationSchema }).strict().optional(),
  labelProvenance: z.object({
    kind: z.enum(['operator-authored', 'model-authored', 'independent-expert-adjudicated']),
    description: text, reviewedBeforeCollection: z.boolean(),
  }).strict(),
  tasks: z.array(z.union([choiceTask, numericTask])).min(1),
  commitments: z.array(commitment).min(1),
}).strict().superRefine((c, ctx) => {
  for (const entries of [c.tasks, c.commitments]) {
    if (new Set(entries.map(e => e.id)).size !== entries.length) ctx.addIssue({ code: 'custom', message: 'Duplicate item ID' })
  }
})
export type ReaderStudyProtocol = z.infer<typeof ReaderStudyProtocolSchema>
export type ReaderCase = z.infer<typeof ReaderCaseSchema>
type Side = z.infer<typeof side>
type Condition = z.infer<typeof condition>
type PublicTask = { id: string; prompt: string } & (
  { kind: 'choice'; choices: string[] } | { kind: 'number'; unit: string }
)
export interface ReaderPacket {
  schemaVersion: 1
  id: string
  studyDigest: string
  audience: ReaderStudyProtocol['audience']
  instructions: string
  trials: { id: string; instruction: string; A: string; B: string; first: Side;
    tasks: PublicTask[]; source: string; commitments: { id: string; statement: string }[];
    presentation?: { A: ReaderPresentation; B: ReaderPresentation } }[]
  digest: string
}
export interface ReaderStudyRegistration {
  schemaVersion: 1
  id: string
  protocol: ReaderStudyProtocol
  cases: ReaderCase[]
  digest: string
}
export interface ReaderAnswerKey {
  schemaVersion: 1
  registration: ReaderStudyRegistration
  packetDigest: string
  packetId: string
  mappings: { trialId: string; caseId: string; A: Condition; B: Condition }[]
  digest: string
}

const taskAnswer = z.union([text, z.object({ value: z.number().finite(), unit: text }).strict()])
export const ReaderResponseSchema = z.object({
  schemaVersion: z.literal(1), packetId: text, packetDigest: digestText,
  participant: z.object({
    id: text, kind: z.enum(['human', 'model', 'test']), background: text,
    eligibility: z.array(z.boolean()).min(1), previouslySawMaterials: z.boolean(),
  }).strict(),
  firstExposure: z.array(z.object({
    trialId: text, side, answers: z.record(text, taskAnswer),
    elapsedSeconds: z.number().finite().nonnegative(),
    effort: z.number().int().min(1).max(7),
  }).strict()),
  comparisons: z.array(z.object({
    trialId: text, preference: z.enum(['A', 'B', 'tie', 'cannot-judge']),
    fidelity: z.record(text, z.object({ A: fidelityVerdict, B: fidelityVerdict }).strict()),
    elapsedSeconds: z.number().finite().nonnegative(),
  }).strict()),
  additionalCost: cost,
  presentationViews: z.array(ReaderPresentationViewSchema).max(1000).optional(),
}).strict()
export type ReaderResponse = z.infer<typeof ReaderResponseSchema>

const useSchema = z.object({
  priorAnalyses: z.number().int().nonnegative(), adaptedUsingTheseCases: z.boolean(),
  independentParticipants: z.boolean(), registrationRecordedBeforeCollection: z.boolean(),
  labelsReviewedBeforeCollection: z.boolean(),
}).strict()
export type ReaderEvidenceUse = z.infer<typeof useSchema>

function requireThat(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message) }
/** Canonical, finite JSON only. Hashes detect changes; they do not authenticate a study. */
export function studyDigest(value: unknown): string {
  const ancestors = new Set<object>()
  const canonical = (item: unknown): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
    if (typeof item === 'number' && Number.isFinite(item)) return item
    if (Array.isArray(item)) {
      requireThat(!ancestors.has(item), 'Cyclic study identity')
      requireThat(Object.getOwnPropertySymbols(item).length === 0 && Object.keys(item).length === item.length
        && Object.keys(item).every((key, index) => key === String(index)), 'Sparse or augmented array in study')
      ancestors.add(item)
      const result = item.map(canonical)
      ancestors.delete(item)
      return result
    }
    requireThat(typeof item === 'object' && item !== null && Object.getPrototypeOf(item) === Object.prototype,
      'Study identity must be finite JSON')
    requireThat(!ancestors.has(item), 'Cyclic study identity')
    requireThat(Reflect.ownKeys(item).length === Object.keys(item).length && Object.values(Object.getOwnPropertyDescriptors(item))
      .every(descriptor => 'value' in descriptor), 'Study identity cannot contain symbols, hidden properties or accessors')
    ancestors.add(item)
    const result = Object.fromEntries(Object.keys(item).sort().map(k => [k, canonical((item as Record<string, unknown>)[k])]))
    ancestors.delete(item)
    return result
  }
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}
const unsigned = <T extends { digest: string }>(value: T): Omit<T, 'digest'> => {
  const { digest: _digest, ...rest } = value
  return rest
}
const checkDigest = (value: { digest: string }, label: string): void => {
  requireThat(studyDigest(unsigned(value)) === value.digest, `${label} digest mismatch`)
}
const shuffle = <T>(items: readonly T[]): T[] => {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const old = copy[i]!
    copy[i] = copy[j]!
    copy[j] = old
  }
  return copy
}
const seal = <T extends object>(value: T): T & { digest: string } => ({ ...value, digest: studyDigest(value) })

export function registerReaderStudy(protocolInput: unknown, casesInput: unknown): ReaderStudyRegistration {
  const protocol = ReaderStudyProtocolSchema.parse(protocolInput)
  const cases = z.array(ReaderCaseSchema).parse(casesInput)
  requireThat(cases.length === protocol.plannedCases, 'Case count differs from the fixed protocol')
  requireThat(new Set(cases.map(c => c.id)).size === cases.length, 'Duplicate case ID')
  requireThat(!cases.some(c => c.presentation) || protocol.mode === 'exploratory', 'Rendered reader studies currently support exploratory interpretation only')
  return seal({ schemaVersion: 1 as const, id: randomUUID(), protocol, cases })
}

function validateRegistration(registration: ReaderStudyRegistration): void {
  requireThat(registration.schemaVersion === 1, 'Unsupported registration version')
  checkDigest(registration, 'Registration')
  // Validate content as well as its digest: the caller can recompute any unsigned hash.
  registerReaderStudy(registration.protocol, registration.cases)
}

/** Each packet is for one independent participant, with both conditions represented. */
export function prepareReaderPacket(registration: ReaderStudyRegistration, options: { firstCondition?: Condition } = {}): { packet: ReaderPacket; answerKey: ReaderAnswerKey } {
  validateRegistration(registration)
  requireThat(options.firstCondition === undefined || registration.protocol.assignment === 'between-participant-single-case', 'First-condition overrides are only for between-participant allocation')
  if (options.firstCondition !== undefined) condition.parse(options.firstCondition)
  const cases = shuffle(registration.cases)
  const conditions = registration.protocol.assignment === 'between-participant-single-case'
    ? [options.firstCondition ?? (randomInt(2) === 0 ? 'baseline' : 'candidate')]
    : shuffle(cases.map((_, i) => i < cases.length / 2 ? 'baseline' as const : 'candidate' as const))
  const mappings: ReaderAnswerKey['mappings'] = []
  const trials = cases.map((c, i) => {
    const id = randomUUID()
    const A = randomInt(2) === 0 ? 'baseline' : 'candidate'
    const B = A === 'baseline' ? 'candidate' : 'baseline'
    mappings.push({ trialId: id, caseId: c.id, A, B })
    return {
      id, instruction: c.instruction, A: c[A], B: c[B], first: (A === conditions[i] ? 'A' : 'B') as Side,
      ...(c.presentation ? { presentation: { A: c.presentation[A], B: c.presentation[B] } } : {}),
      tasks: c.tasks.map((task): PublicTask => task.kind === 'choice'
        ? { id: task.id, prompt: task.prompt, kind: 'choice', choices: [...task.choices] }
        : { id: task.id, prompt: task.prompt, kind: 'number', unit: task.unit }),
      source: c.source,
      commitments: c.commitments.map(({ id: commitmentId, statement }) => ({ id: commitmentId, statement })),
    }
  })
  const packet = seal({
    schemaVersion: 1 as const, id: randomUUID(), studyDigest: registration.digest,
    audience: registration.protocol.audience,
    instructions: 'Answer every first-exposure task before inspecting another version or its source. Then compare A/B without source, and finally assess fidelity against the source. Do not look up answers or inspect the answer key.',
    trials,
  })
  const answerKey = seal({ schemaVersion: 1 as const, registration, packetId: packet.id, packetDigest: packet.digest, mappings })
  return { packet, answerKey }
}

export function validateReaderPacket(packet: ReaderPacket, key: ReaderAnswerKey): void {
  requireThat(packet.schemaVersion === 1 && key.schemaVersion === 1, 'Unsupported study packet version')
  checkDigest(packet, 'Packet')
  checkDigest(key, 'Answer key')
  validateRegistration(key.registration)
  requireThat(packet.id === key.packetId && packet.digest === key.packetDigest && packet.studyDigest === key.registration.digest,
    'Packet and answer key do not match')
  requireThat(key.mappings.length === packet.trials.length && packet.trials.length === key.registration.cases.length,
    'Incomplete packet mapping')
  requireThat(new Set(key.mappings.map(m => m.trialId)).size === key.mappings.length &&
    new Set(key.mappings.map(m => m.caseId)).size === key.mappings.length &&
    new Set(packet.trials.map(t => t.id)).size === packet.trials.length, 'Duplicate packet mapping')
  const first: Condition[] = []
  for (const trial of packet.trials) {
    const map = key.mappings.find(m => m.trialId === trial.id)
    const c = key.registration.cases.find(c => c.id === map?.caseId)
    requireThat(map && c && map.A !== map.B && condition.safeParse(map.A).success && condition.safeParse(map.B).success,
      'Invalid condition mapping')
    requireThat(side.safeParse(trial.first).success && trial.A === c[map.A] && trial.B === c[map.B] && trial.source === c.source,
      'Packet text does not match the registered case')
    requireThat(studyDigest(trial.presentation ?? null) === studyDigest(c.presentation ? { A: c.presentation[map.A], B: c.presentation[map.B] } : null), 'Packet presentation differs from registration')
    const tasks = c.tasks.map((task): PublicTask => task.kind === 'choice'
      ? { id: task.id, prompt: task.prompt, kind: 'choice', choices: [...task.choices] }
      : { id: task.id, prompt: task.prompt, kind: 'number', unit: task.unit })
    requireThat(studyDigest(trial.tasks) === studyDigest(tasks) && studyDigest(trial.commitments) ===
      studyDigest(c.commitments.map(({ id, statement }) => ({ id, statement }))) && trial.instruction === c.instruction,
    'Packet questions differ from the registered case')
    first.push(map[trial.first])
  }
  if (key.registration.protocol.assignment !== 'between-participant-single-case')
    requireThat(first.filter(c => c === 'baseline').length === first.length / 2, 'First exposure must be balanced')
  requireThat(studyDigest(packet.audience) === studyDigest(key.registration.protocol.audience), 'Audience mismatch')
}

/** Validate a returned ballot without silently dropping unknown, repeated or malformed answers. */
export function validateReaderResponse(packet: ReaderPacket, key: ReaderAnswerKey, input: unknown): ReaderResponse {
  validateReaderPacket(packet, key)
  const response = ReaderResponseSchema.parse(input)
  requireThat(response.packetId === packet.id && response.packetDigest === packet.digest, 'Response belongs to another packet')
  requireThat(response.participant.eligibility.length === packet.audience.eligibility.length, 'Eligibility questions are incomplete')
  for (const rows of [response.firstExposure, response.comparisons]) {
    requireThat(new Set(rows.map(r => r.trialId)).size === rows.length, 'Duplicate response trial')
    requireThat(rows.every(r => packet.trials.some(t => t.id === r.trialId)), 'Unknown response trial')
  }
  for (const row of response.firstExposure) {
    const trial = packet.trials.find(t => t.id === row.trialId)!
    requireThat(row.side === trial.first, 'First-exposure response is for the wrong condition')
    for (const [id, answer] of Object.entries(row.answers)) {
      const task = trial.tasks.find(t => t.id === id)
      requireThat(task, 'Unknown task answer')
      if (answer === 'cannot-judge') continue
      requireThat(task.kind === 'choice' ? typeof answer === 'string' && task.choices.includes(answer)
        : typeof answer === 'object' && answer.unit === task.unit, 'Answer does not match the task type or unit')
    }
  }
  for (const row of response.comparisons) {
    const trial = packet.trials.find(t => t.id === row.trialId)!
    requireThat(Object.keys(row.fidelity).every(id => trial.commitments.some(c => c.id === id)), 'Unknown fidelity answer')
  }
  const views = response.presentationViews ?? []
  requireThat(new Set(views.map(view => view.id)).size === views.length, 'Duplicate presentation opening')
  for (const view of views) {
    const trial = packet.trials.find(item => item.id === view.trialId)
    requireThat(trial?.presentation && trial.presentation[view.side].htmlDigest === view.presentationDigest, 'Presentation opening is for another registered surface')
    requireThat(view.phase !== 'first-exposure' || view.side === trial.first, 'First exposure opened an unassigned presentation')
  }
  for (const row of response.firstExposure) {
    const trial = packet.trials.find(item => item.id === row.trialId)!
    requireThat(!trial.presentation || views.some(view => view.trialId === row.trialId && view.side === row.side && view.phase === 'first-exposure'), 'Rendered first exposure needs a recorded presentation opening')
  }
  for (const row of response.comparisons) {
    const trial = packet.trials.find(item => item.id === row.trialId)!
    requireThat(!trial.presentation || ['A', 'B'].every(s => views.some(view => view.trialId === row.trialId && view.side === s && view.phase === 'preference')), 'Rendered preference needs both presentation openings before source reveal')
  }
  return response
}

const mean = (values: number[]): number | null => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
const sumCosts = (vectors: Record<string, number>[]): Record<string, number> => {
  const out: Record<string, number> = Object.create(null) as Record<string, number>
  for (const v of vectors) for (const [unit, value] of Object.entries(v)) out[unit] = (out[unit] ?? 0) + value
  return out
}

/** Analysis unit is a participant; repeated questions/cases are never counted as independent readers. */
export function assessReaderStudy(
  registration: ReaderStudyRegistration,
  sessions: { packet: ReaderPacket; answerKey: ReaderAnswerKey; response: unknown }[],
  suppliedUse: ReaderEvidenceUse,
) {
  validateRegistration(registration)
  const use = useSchema.parse(suppliedUse)
  const { protocol } = registration
  requireThat(sessions.length <= protocol.plannedParticipants, 'More participants than registered')
  const checked = sessions.map(s => {
    requireThat(s.answerKey.registration.digest === registration.digest, 'Session uses another study registration')
    return { ...s, response: validateReaderResponse(s.packet, s.answerKey, s.response) }
  })
  requireThat(new Set(checked.map(s => s.packet.id)).size === checked.length, 'Packet replayed across participants')
  requireThat(new Set(checked.map(s => s.response.participant.id)).size === checked.length, 'Duplicate participant')

  const participantRows = checked.map(({ packet, answerKey, response }) => {
    const values: Record<Condition, { accuracy: number[]; seconds: number[]; effort: number[]; fidelityFailure: number[];
      fidelityJudgeError: number[] }> = {
      baseline: { accuracy: [], seconds: [], effort: [], fidelityFailure: [], fidelityJudgeError: [] },
      candidate: { accuracy: [], seconds: [], effort: [], fidelityFailure: [], fidelityJudgeError: [] },
    }
    let missing = 0
    let cannotJudge = 0
    const preferences: number[] = []
    for (const trial of packet.trials) {
      const mapping = answerKey.mappings.find(m => m.trialId === trial.id)!
      const c = registration.cases.find(c => c.id === mapping.caseId)!
      const first = response.firstExposure.find(r => r.trialId === trial.id)
      if (!first) { missing += c.tasks.length; values[mapping[trial.first]].accuracy.push(0) }
      else {
        const scores: number[] = []
        for (const task of c.tasks) {
          const answer = first.answers[task.id]
          if (answer === undefined) { missing++; scores.push(0); continue }
          if (answer === 'cannot-judge') { cannotJudge++; scores.push(0); continue }
          scores.push(task.kind === 'choice' ? Number(answer === task.answer)
            : Number(typeof answer === 'object' && Math.abs(answer.value - task.answer) <= task.absoluteTolerance))
        }
        // Equal case weighting, then equal participant weighting; incomplete cases do not count as complete evidence.
        values[mapping[first.side]].accuracy.push(mean(scores) ?? 0)
        values[mapping[first.side]].seconds.push(first.elapsedSeconds)
        values[mapping[first.side]].effort.push(first.effort)
      }
      const comparison = response.comparisons.find(r => r.trialId === trial.id)
      if (!comparison) { missing += 1 + c.commitments.length * 2; continue }
      if (comparison.preference === 'cannot-judge') cannotJudge++
      else preferences.push(comparison.preference === 'tie' ? 0 : mapping[comparison.preference] === 'candidate' ? 1 : -1)
      for (const commitment of c.commitments) {
        const verdict = comparison.fidelity[commitment.id]
        if (!verdict) { missing += 2; continue }
        for (const s of ['A', 'B'] as const) {
          const observed = verdict[s]
          const arm = mapping[s]
          if (observed === 'cannot-judge') { cannotJudge++; continue }
          values[arm].fidelityFailure.push(Number(observed === 'changed-or-missing'))
          if (commitment[arm] !== 'cannot-judge') values[arm].fidelityJudgeError.push(Number(observed !== commitment[arm]))
        }
      }
    }
    const a = values.baseline
    const b = values.candidate
    const baselineAccuracy = mean(a.accuracy)
    const candidateAccuracy = mean(b.accuracy)
    const baselineSeconds = mean(a.seconds)
    const candidateSeconds = mean(b.seconds)
    const baselineFidelityFailure = mean(a.fidelityFailure)
    const candidateFidelityFailure = mean(b.fidelityFailure)
    const armUtility = (accuracy: number | null, seconds: number | null, fidelity: number | null) =>
      accuracy === null || seconds === null || fidelity === null ? null
        : -(1 - accuracy) * protocol.decisionCosts.incorrectTaskAnswer - fidelity * protocol.decisionCosts.fidelityFailure
          - seconds * protocol.decisionCosts.readerSecond
    return {
      participantId: response.participant.id,
      eligible: response.participant.kind === 'human' && response.participant.eligibility.every(Boolean)
        && !response.participant.previouslySawMaterials,
      kind: response.participant.kind, background: response.participant.background,
      missing, cannotJudge, baselineAccuracy, candidateAccuracy,
      comprehensionGain: baselineAccuracy === null || candidateAccuracy === null ? null : candidateAccuracy - baselineAccuracy,
      preferenceGain: mean(preferences), baselineSeconds, candidateSeconds,
      baselineEffort: mean(a.effort), candidateEffort: mean(b.effort),
      baselineFidelityFailure, candidateFidelityFailure,
      baselineFidelityJudgeError: mean(a.fidelityJudgeError), candidateFidelityJudgeError: mean(b.fidelityJudgeError),
      baselineUtility: armUtility(baselineAccuracy, baselineSeconds, baselineFidelityFailure),
      candidateUtility: armUtility(candidateAccuracy, candidateSeconds, candidateFidelityFailure),
      comparisonSeconds: response.comparisons.reduce((total, c) => total + c.elapsedSeconds, 0),
    }
  })
  const eligible = participantRows.filter(r => r.eligible)
  const missingParticipants = protocol.plannedParticipants - checked.length
  const betweenGroupBalanceComplete = protocol.assignment !== 'between-participant-single-case' ||
    eligible.filter(row => row.baselineAccuracy !== null).length === protocol.plannedParticipants / 2 &&
    eligible.filter(row => row.candidateAccuracy !== null).length === protocol.plannedParticipants / 2
  const incomplete = missingParticipants > 0 || eligible.length !== checked.length || eligible.some(r => r.missing > 0 || r.cannotJudge > 0) || !betweenGroupBalanceComplete
  const fresh = protocol.mode === 'confirmatory' && use.priorAnalyses === 0 && !use.adaptedUsingTheseCases
    && use.independentParticipants && use.registrationRecordedBeforeCollection && use.labelsReviewedBeforeCollection
    && registration.cases.every(c => c.labelProvenance.reviewedBeforeCollection && c.labelProvenance.kind !== 'model-authored')
  const average = (field: keyof typeof eligible[number]): number | null => mean(eligible.map(r => r[field]).filter((n): n is number => typeof n === 'number'))
  // Three one-sided Hoeffding bounds, alpha/3 each. Each participant contributes one bounded summary.
  // Validity requires independent participant clusters and the fixed assigned-case protocol. No case-population transfer.
  const radius = incomplete || !fresh || eligible.length === 0 ? null
    : Math.sqrt(Math.log(3 / protocol.alpha) / (2 * eligible.length))
  const baselineAccuracy = average('baselineAccuracy')
  const candidateAccuracy = average('candidateAccuracy')
  const comprehensionGain = protocol.assignment === 'between-participant-single-case'
    ? baselineAccuracy === null || candidateAccuracy === null ? null : candidateAccuracy - baselineAccuracy
    : average('comprehensionGain')
  const preferenceGain = average('preferenceGain')
  const candidateFidelityFailure = average('candidateFidelityFailure')
  const bounds = radius === null || comprehensionGain === null || preferenceGain === null || candidateFidelityFailure === null ? null : {
    comprehensionGainLower: Math.max(-1, comprehensionGain - 2 * radius),
    preferenceGainLower: Math.max(-1, preferenceGain - 2 * radius),
    candidateFidelityFailureUpper: Math.min(1, candidateFidelityFailure + radius),
    simultaneousConfidence: 1 - protocol.alpha,
    method: 'One-sided Hoeffding bounds on independent participant summaries; alpha/3 per criterion.',
  }
  const passes = bounds !== null && bounds.comprehensionGainLower >= protocol.criteria.minimumComprehensionGain
    && bounds.preferenceGainLower >= protocol.criteria.minimumPreferenceGain
    && bounds.candidateFidelityFailureUpper <= protocol.criteria.maximumCandidateFidelityFailure
  return {
    schemaVersion: 1, studyDigest: registration.digest,
    evidenceDigest: studyDigest(checked.map(s => ({ packet: s.packet.digest, response: s.response })).sort((a, b) => a.packet.localeCompare(b.packet))),
    status: incomplete ? 'insufficient-evidence' : !fresh ? 'exploratory-only' : passes ? 'meets-registered-criteria' : 'does-not-meet-registered-criteria',
    plannedParticipants: protocol.plannedParticipants, receivedParticipants: checked.length, eligibleParticipants: eligible.length, missingParticipants,
    audience: protocol.audience, scope: protocol.scope, identities: { baseline: protocol.baseline.identity, candidate: protocol.candidate.identity },
    observed: {
      baselineAccuracy, candidateAccuracy, comprehensionGain, preferenceGain,
      baselineFidelityFailure: average('baselineFidelityFailure'), candidateFidelityFailure,
      baselineSeconds: average('baselineSeconds'), candidateSeconds: average('candidateSeconds'),
      baselineEffort: average('baselineEffort'), candidateEffort: average('candidateEffort'),
      baselineUtility: average('baselineUtility'), candidateUtility: average('candidateUtility'), utilityUnit: protocol.decisionCosts.unit,
    },
    bounds, participantRows,
    assignment: protocol.assignment ?? 'within-participant-balanced',
    betweenGroupBalanceComplete,
    comprehensionParticipants: { baseline: eligible.filter(row => row.baselineAccuracy !== null).length, candidate: eligible.filter(row => row.candidateAccuracy !== null).length },
    presentationConditions: checked.flatMap(session => (session.response.presentationViews ?? []).map(view => ({
      kind: session.response.participant.kind, trialId: view.trialId, side: view.side, phase: view.phase, presentationDigest: view.presentationDigest,
      viewport: view.viewport, hostViewport: view.hostViewport, toolbarPixels: view.toolbarPixels,
    }))),
    generationCost: { baseline: protocol.baseline.generationCost, candidate: protocol.candidate.generationCost },
    generationCostStatus: {
      baseline: Object.keys(protocol.baseline.generationCost).length ? 'reported' : 'unreported',
      candidate: Object.keys(protocol.candidate.generationCost).length ? 'reported' : 'unreported',
    },
    collectionCost: sumCosts(checked.map(s => s.response.additionalCost)),
    evidenceUse: use,
    limitations: [
      'Self-reported humans, eligibility, elapsed time, prior exposure and evidence use are operator attestations, not authenticated facts.',
      'Reference answers and source commitments require independent review; fidelity ratings are reader observations, not established semantic truth.',
      'Comprehension uses first exposure only. Later A/B preference and fidelity have source/order/carryover limitations and are reported separately.',
      'Repeated questions are clustered within a participant. Bounds, when eligible, cover the frozen case set and specified reader population, not unseen domains.',
      'Only the three registered criteria receive a simultaneous bound. Utility and time are descriptive; costs are declared decision weights and separate accounting units.',
      'Unanswered and cannot-judge comprehension items receive zero credit in descriptive accuracy; their counts remain visible and block complete evidence. Unreported costs are unknown, not zero.',
      'Digests are integrity bindings, not signatures, trusted timestamps, proof of preregistration or protection against undisclosed repeated analysis.',
      'Single-case between-participant comprehension is the difference of observed group means, with no inherited paired confidence bound. Rendered studies are exploratory and report actual iframe viewports; full-page equivalence requires separate measurement.',
    ],
  }
}
