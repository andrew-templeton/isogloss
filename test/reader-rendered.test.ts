import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assessReaderStudy, prepareReaderPacket, registerReaderStudy, validateReaderResponse,
  type ReaderStudyProtocol, type ReaderCase, type ReaderPacket, type ReaderResponse,
} from '../src/study/reader.js'
import { presentationDigest, ReaderPresentationSchema, type ReaderPresentationView } from '../src/study/presentation.js'
import { startReaderStudyServer } from '../src/study/server.js'

const identity = { protocol: 'render-test/v1', implementationDigest: 'a'.repeat(64), configurationDigest: 'b'.repeat(64), scopeDigest: 'c'.repeat(64) }
function fixture() {
  const surface = (label: string) => {
    const html = `<!doctype html><body><p>${label}</p><script>document.body.dataset.ready='true'</script></body>`
    return { schemaVersion: 1 as const, kind: 'trusted-html' as const, id: label, html, htmlDigest: presentationDigest(html),
      template: { id: 'trusted-test', version: '1', implementationDigest: 'd'.repeat(64) }, expectedViewports: [{ width: 390, height: 844 }] }
  }
  const protocol: ReaderStudyProtocol = { schemaVersion: 1, id: 'rendered-control', version: '1', mode: 'exploratory', assignment: 'between-participant-single-case',
    audience: { id: 'test-only', background: 'Synthetic protocol fixture', eligibility: ['Test eligibility'] }, scope: 'No actual human population', samplingFrame: 'Protocol fixture only', recruitment: 'None',
    plannedParticipants: 2, plannedCases: 1, unitOfIndependence: 'participant', alpha: 0.05,
    criteria: { minimumComprehensionGain: 0.1, minimumPreferenceGain: 0.1, maximumCandidateFidelityFailure: 0.1 },
    decisionCosts: { unit: 'test', incorrectTaskAnswer: 1, fidelityFailure: 1, readerSecond: 0 },
    baseline: { label: 'SECRET-BASELINE', identity, generationCost: {} }, candidate: { label: 'SECRET-CANDIDATE', identity, generationCost: {} }, exclusions: [] }
  const item: ReaderCase = { id: 'single-case', instruction: 'Inspect the assigned surface', source: 'SECRET-SOURCE', baseline: 'FALLBACK-ONE', candidate: 'FALLBACK-TWO',
    presentation: { baseline: surface('SURFACE-ONE'), candidate: surface('SURFACE-TWO') },
    labelProvenance: { kind: 'model-authored', reviewedBeforeCollection: false, description: 'Synthetic fixture only' },
    tasks: [{ id: 'amount', kind: 'number', prompt: 'Amount?', answer: 918273, unit: 'USD', absoluteTolerance: 0, sourceRationale: 'SECRET-RATIONALE' }],
    commitments: [{ id: 'value', statement: 'Preserve the stated amount', baseline: 'preserved', candidate: 'preserved', sourceRationale: 'SECRET-LABEL-RATIONALE' }] }
  const registration = registerReaderStudy(protocol, [item])
  const first = prepareReaderPacket(registration, { firstCondition: 'baseline' })
  const other = prepareReaderPacket(registration, { firstCondition: 'candidate' })
  return { protocol, item, registration, ...first, other }
}
function view(packet: ReaderPacket, side: 'A' | 'B', phase: ReaderPresentationView['phase']): ReaderPresentationView {
  const trial = packet.trials[0]!
  return { id: `${phase}-${side}`, trialId: trial.id, side, phase, presentationDigest: trial.presentation![side].htmlDigest,
    mode: 'sandboxed-iframe', viewport: { width: 390, height: 844, devicePixelRatio: 1 }, hostViewport: { width: 390, height: 888, devicePixelRatio: 1 },
    toolbarPixels: 44, openedAt: 1, closedAt: 3, userAgent: 'TEST-ONLY', events: [{ kind: 'loaded', at: 2, scrollY: 0, viewport: { width: 390, height: 844, devicePixelRatio: 1 } }] }
}
const actor = { id: 'automated-only', kind: 'test' as const, background: 'Protocol test, not a reader observation', eligibility: [true], previouslySawMaterials: false }
const opened: { close(): Promise<void> }[] = []; const directories: string[] = []
afterEach(async () => { for (const server of opened.splice(0)) await server.close(); for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })
async function setup(trust = true) {
  const f = fixture(); const directory = await mkdtemp(join(tmpdir(), 'isogloss-rendered-test-')); directories.push(directory)
  for (const folder of ['public', 'private', 'responses']) await mkdir(join(directory, folder))
  await writeFile(join(directory, 'private', 'registration.json'), JSON.stringify(f.registration))
  await writeFile(join(directory, 'private', `${f.packet.id}.key.json`), JSON.stringify(f.answerKey))
  await writeFile(join(directory, 'public', `${f.packet.id}.json`), JSON.stringify(f.packet))
  const server = await startReaderStudyServer({ runDirectory: directory, html: '<!doctype html><title>Shell only</title>',
    trustedPresentationDigests: trust ? Object.values(f.item.presentation!).map(value => value.htmlDigest) : [] })
  opened.push(server)
  const url = `${server.baseUrl}/api/reader/${f.packet.id}`
  const get = async () => (await fetch(url)).json() as Promise<{ revision: number; phase: string; trial?: { presentation?: { url: string } } }>
  const post = async (state: { revision: number; phase: string }, answer: unknown, presentationViews?: ReaderPresentationView[]) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: state.revision, phase: state.phase, answer, ...(presentationViews ? { presentationViews } : {}) }) })
    return { code: response.status, body: await response.json() as { revision: number; phase: string; trial?: { presentation?: { url: string }; source?: string } } }
  }
  const presentationUrl = (side: 'A' | 'B') => `${url}/presentation/${f.packet.trials[0]!.id}/${side}`
  return { ...f, directory, server, url, get, post, presentationUrl }
}
const noSecrets = (value: unknown) => {
  const serialized = JSON.stringify(value)
  for (const secret of ['SECRET-BASELINE', 'SECRET-CANDIDATE', 'SECRET-RATIONALE', 'SECRET-LABEL-RATIONALE', '918273']) expect(serialized).not.toContain(secret)
}

describe('rendered reader protocol', () => {
  it('preserves legacy balance rules and binds rendered bytes before packet preparation', () => {
    const f = fixture()
    expect(() => registerReaderStudy({ ...f.protocol, assignment: undefined }, [f.item])).toThrow(/even number/)
    expect(() => registerReaderStudy({ ...f.protocol, mode: 'confirmatory' }, [f.item])).toThrow(/exploratory/)
    const surface = f.item.presentation!.baseline
    expect(() => ReaderPresentationSchema.parse({ ...surface, html: surface.html + 'changed' })).toThrow(/bytes changed/)
  })
  it('requires the operator trust allowlist rather than trusting a case declaration alone', async () => {
    const f = await setup(false)
    expect((await fetch(f.url)).status).toBe(400)
    expect((await fetch(f.presentationUrl('A'))).status).toBe(400)
  })
  it('gates actual HTML endpoints and source reveal behind persisted phase responses', async () => {
    const f = await setup(); const trial = f.packet.trials[0]!; const other = trial.first === 'A' ? 'B' : 'A'
    expect((await fetch(f.presentationUrl(trial.first))).status).toBe(400)
    const initial = await f.get(); noSecrets(initial)
    const first = await f.post(initial, actor); expect(first.code).toBe(200)
    expect(JSON.stringify(first.body)).not.toContain('FALLBACK')
    expect(JSON.stringify(first.body)).not.toContain('SECRET-SOURCE')
    expect((await fetch(f.presentationUrl(other))).status).toBe(400)
    const allowed = await fetch(f.presentationUrl(trial.first)); expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-security-policy')).toContain("sandbox allow-scripts; default-src 'none'")
    expect(allowed.headers.get('content-security-policy')).toContain("script-src 'sha256-")
    const html = await allowed.text(); expect(html).toContain('SURFACE-ONE'); expect(html).not.toContain('SURFACE-TWO'); noSecrets(html)
    const answer = { answers: { amount: { value: 0, unit: 'USD' } }, effort: 3 }
    expect((await f.post(first.body, answer)).code).toBe(400)
    const preference = await f.post(first.body, answer, [view(f.packet, trial.first, 'first-exposure')]); expect(preference.code).toBe(200)
    expect((await fetch(f.presentationUrl(other))).status).toBe(200)
    expect(JSON.stringify(preference.body)).not.toContain('SECRET-SOURCE')
    expect((await f.post(preference.body, 'tie', [view(f.packet, 'A', 'preference')])).code).toBe(400)
    const fidelity = await f.post(preference.body, 'tie', [view(f.packet, 'A', 'preference'), view(f.packet, 'B', 'preference')]); expect(fidelity.code).toBe(200)
    expect(fidelity.body.trial?.source).toBe('SECRET-SOURCE'); noSecrets(fidelity.body)
    const complete = await f.post(fidelity.body, { value: { A: 'cannot-judge', B: 'cannot-judge' } }); expect(complete.code).toBe(200)
    const response = await (await fetch(f.url + '/response')).json() as ReaderResponse
    expect(response.presentationViews).toHaveLength(3)
    expect(response.presentationViews?.[0]?.viewport.height).toBe(844)
    expect(response.participant.kind).toBe('test')
    const assessment = assessReaderStudy(f.registration, [{ packet: f.packet, answerKey: f.answerKey, response }],
      { priorAnalyses: 0, adaptedUsingTheseCases: false, independentParticipants: false, registrationRecordedBeforeCollection: true, labelsReviewedBeforeCollection: false })
    expect(assessment.eligibleParticipants).toBe(0); expect(assessment.bounds).toBeNull()
  })
  it('rejects stale presentation identities, wrong-side first views and malformed opening times', () => {
    const f = fixture(); const trial = f.packet.trials[0]!
    const response = { schemaVersion: 1, packetId: f.packet.id, packetDigest: f.packet.digest, participant: actor,
      firstExposure: [{ trialId: trial.id, side: trial.first, answers: { amount: { value: 0, unit: 'USD' } }, effort: 3, elapsedSeconds: 1 }],
      comparisons: [], additionalCost: {}, presentationViews: [view(f.packet, trial.first, 'first-exposure')] }
    expect(() => validateReaderResponse(f.packet, f.answerKey, { ...response, presentationViews: [{ ...response.presentationViews[0], presentationDigest: 'e'.repeat(64) }] })).toThrow(/another registered surface/)
    expect(() => validateReaderResponse(f.packet, f.answerKey, { ...response, presentationViews: [view(f.packet, trial.first === 'A' ? 'B' : 'A', 'first-exposure')] })).toThrow(/unassigned/)
    expect(() => validateReaderResponse(f.packet, f.answerKey, { ...response, presentationViews: [{ ...response.presentationViews[0], closedAt: 0 }] })).toThrow(/Incomplete/)
  })
  it('computes a between-group descriptive difference without inventing paired-reader observations', () => {
    // Synthetic arithmetic fixtures marked as humans only to exercise the schema's eligible-group calculation.
    // These objects are never written to an empirical run or counted as actual readers.
    const f = fixture()
    const sessions = [f, f.other].map((entry, index) => {
      const trial = entry.packet.trials[0]!
      return { packet: entry.packet, answerKey: entry.answerKey, response: { schemaVersion: 1, packetId: entry.packet.id, packetDigest: entry.packet.digest,
        participant: { ...actor, id: `synthetic-unit-fixture-${index}`, kind: 'human' },
        firstExposure: [{ trialId: trial.id, side: trial.first, answers: { amount: { value: index === 1 ? 918273 : 0, unit: 'USD' } }, effort: 3, elapsedSeconds: 1 }],
        comparisons: [{ trialId: trial.id, preference: 'tie', fidelity: { value: { A: 'preserved', B: 'preserved' } }, elapsedSeconds: 1 }], additionalCost: {},
        presentationViews: [view(entry.packet, trial.first, 'first-exposure'), view(entry.packet, 'A', 'preference'), view(entry.packet, 'B', 'preference')] } }
    })
    const result = assessReaderStudy(f.registration, sessions, { priorAnalyses: 0, adaptedUsingTheseCases: false, independentParticipants: true, registrationRecordedBeforeCollection: true, labelsReviewedBeforeCollection: false })
    expect(result.observed).toMatchObject({ baselineAccuracy: 0, candidateAccuracy: 1, comprehensionGain: 1 })
    expect(result.comprehensionParticipants).toEqual({ baseline: 1, candidate: 1 })
    expect(result.participantRows.every(row => row.comprehensionGain === null)).toBe(true)
    expect(result.bounds).toBeNull(); expect(result.status).toBe('exploratory-only')
  })
})
