import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareReaderPacket, registerReaderStudy, type ReaderStudyProtocol } from '../src/study/reader.js'
import { startReaderStudyServer } from '../src/study/server.js'

const opened: { close(): Promise<void> }[] = []
const directories: string[] = []
interface TestPayload {
  revision: number; phase: string;
  trial: { text: string; A: string; B: string; source: string };
  firstExposure: unknown[]; comparisons: unknown[]; participant: { kind: string };
}
afterEach(async () => {
  for (const server of opened.splice(0)) await server.close()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'isogloss-staged-reader-test-'))
  directories.push(directory)
  for (const name of ['private', 'public', 'responses']) await mkdir(join(directory, name))
  const identity = { protocol: 'test-only/v1', implementationDigest: 'a'.repeat(64), configurationDigest: 'b'.repeat(64), scopeDigest: 'c'.repeat(64) }
  const protocol: ReaderStudyProtocol = {
    schemaVersion: 1, id: 'network-boundary', version: '1', mode: 'exploratory',
    audience: { id: 'test-only', background: 'Test actor', eligibility: ['I am a test actor.'] },
    scope: 'Protocol test only', samplingFrame: 'No human sample', recruitment: 'None',
    plannedParticipants: 1, plannedCases: 2, unitOfIndependence: 'participant', alpha: 0.05,
    criteria: { minimumComprehensionGain: 0.1, minimumPreferenceGain: 0.1, maximumCandidateFidelityFailure: 0.1 },
    decisionCosts: { unit: 'test', incorrectTaskAnswer: 1, fidelityFailure: 1, readerSecond: 1 },
    baseline: { label: 'SECRET-BASELINE-LABEL', identity, generationCost: {} },
    candidate: { label: 'SECRET-CANDIDATE-LABEL', identity, generationCost: {} }, exclusions: [],
  }
  const registration = registerReaderStudy(protocol, [1, 2].map(i => ({
    id: `source-${i}`, instruction: 'Answer the task.', source: `SECRET-SOURCE-${i}`,
    baseline: `BASELINE-DISPLAY-${i}`, candidate: `CANDIDATE-DISPLAY-${i}`,
    labelProvenance: { kind: 'model-authored', description: 'Test-only label.', reviewedBeforeCollection: false },
    tasks: [{ id: 'task', kind: 'number', prompt: 'What is the amount?', answer: 918273, unit: 'USD', absoluteTolerance: 0, sourceRationale: 'SECRET-RATIONALE' }],
    commitments: [{ id: 'commitment', statement: 'The stated value should be preserved.', baseline: 'preserved', candidate: 'changed-or-missing', sourceRationale: 'SECRET-FIDELITY-LABEL' }],
  })))
  const { packet, answerKey } = prepareReaderPacket(registration)
  await writeFile(join(directory, 'private', 'registration.json'), JSON.stringify(registration))
  await writeFile(join(directory, 'private', `${packet.id}.key.json`), JSON.stringify(answerKey))
  await writeFile(join(directory, 'public', `${packet.id}.json`), JSON.stringify(packet))
  const html = '<!doctype html><title>Empty test shell</title>'
  const running = await startReaderStudyServer({ runDirectory: directory, html })
  opened.push(running)
  const url = `${running.baseUrl}/api/reader/${packet.id}`
  const get = async (path = url) => { const r = await fetch(path); return { code: r.status, body: await r.json() as TestPayload } }
  const post = async (state: { revision: number; phase: string }, answer: unknown) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: state.revision, phase: state.phase, answer }) })
    return { code: r.status, body: await r.json() as TestPayload }
  }
  const stored = async () => JSON.parse(await readFile(join(directory, 'private', 'reader-sessions', `${packet.id}.json`), 'utf8'))
  return { directory, packet, registration, running, url, html, get, post, stored }
}
const participant = { id: 'automated-boundary-test', kind: 'test', background: 'Automated protocol check, not empirical evidence', eligibility: [true], previouslySawMaterials: false }
const firstAnswer = { answers: { task: { value: 0, unit: 'USD' } }, effort: 4 }
const assertNoKey = (body: unknown) => {
  const text = JSON.stringify(body)
  for (const secret of ['SECRET-BASELINE-LABEL', 'SECRET-CANDIDATE-LABEL', 'SECRET-RATIONALE', 'SECRET-FIDELITY-LABEL', '918273']) expect(text).not.toContain(secret)
}

describe('staged reader HTTP boundary', () => {
  it('withholds source, other arm and answer labels until the corresponding recorded phase', async () => {
    const x = await setup()
    const html = await (await fetch(`${x.running.baseUrl}/reader/${x.packet.id}`)).text()
    expect(html).toBe(x.html)
    const intro = (await x.get()).body
    expect(JSON.stringify(intro)).not.toContain('DISPLAY')
    expect(JSON.stringify(intro)).not.toContain('SECRET-SOURCE')
    let first = await x.post(intro, participant)
    expect(first.code).toBe(200)
    for (let index = 0; index < 2; index++) {
      const body = first.body
      expect(body.phase).toBe('first-exposure')
      expect(body.trial.text).toBe(x.packet.trials[index]![x.packet.trials[index]!.first])
      const other = x.packet.trials[index]![x.packet.trials[index]!.first === 'A' ? 'B' : 'A']
      expect(JSON.stringify(body)).not.toContain(other)
      expect(body.trial).not.toHaveProperty('source')
      expect(JSON.stringify(body)).not.toContain('SECRET-SOURCE')
      assertNoKey(body)
      first = await x.post(body, firstAnswer)
      expect((await x.stored()).firstExposure).toHaveLength(index + 1)
    }
    let current = first.body
    for (let index = 0; index < 2; index++) {
      expect(current.phase).toBe('preference')
      expect(current.trial.A).toBe(x.packet.trials[index]!.A)
      expect(current.trial.B).toBe(x.packet.trials[index]!.B)
      expect(JSON.stringify(current)).not.toContain('SECRET-SOURCE')
      const fidelity = await x.post(current, 'tie')
      expect(fidelity.body.phase).toBe('fidelity')
      expect((await x.stored()).pendingPreference).toBe('tie')
      expect(fidelity.body.trial.source).toBe(x.packet.trials[index]!.source)
      assertNoKey(fidelity.body)
      const next = await x.post(fidelity.body, { commitment: { A: 'cannot-judge', B: 'cannot-judge' } })
      expect(next.code).toBe(200)
      current = next.body
    }
    expect(current.phase).toBe('complete')
    const response = await x.get(x.url + '/response')
    expect(response.body.firstExposure).toHaveLength(2)
    expect(response.body.comparisons).toHaveLength(2)
    expect(response.body.participant.kind).toBe('test')
    assertNoKey(response.body)
    const saved = JSON.parse(await readFile(join(x.directory, 'responses', `${x.packet.id}.json`), 'utf8'))
    expect(saved).toEqual(response.body)
  })

  it('rejects out-of-order phase requests, duplicate concurrent writes and premature downloads', async () => {
    const x = await setup()
    const intro = (await x.get()).body
    const skipped = await x.post({ ...intro, phase: 'fidelity' }, {})
    expect(skipped.code).toBe(400)
    expect((await x.get(x.url + '/response')).code).toBe(400)
    const raced = await Promise.all([x.post(intro, participant), x.post(intro, participant)])
    expect(raced.map(r => r.code).sort()).toEqual([200, 400])
    expect((await x.stored()).events).toHaveLength(1)
    const current = (await x.get()).body
    const missing = await x.post(current, { answers: {}, effort: 3 })
    expect(missing.code).toBe(400)
    expect((await x.stored()).revision).toBe(1)
    const badUnit = await x.post(current, { answers: { task: { value: 1, unit: 'different-unit' } }, effort: 3 })
    expect(badUnit.code).toBe(400)
    expect((await x.stored()).revision).toBe(1)
    expect(JSON.stringify((await x.get()).body)).not.toContain('SECRET-SOURCE')
  })

  it('restores first-exposure and preference boundaries from recorded state after restart', async () => {
    const x = await setup()
    let current = (await x.post((await x.get()).body, participant)).body
    current = (await x.post(current, firstAnswer)).body
    await x.running.close()
    const restored = await startReaderStudyServer({ runDirectory: x.directory, html: x.html })
    opened.push(restored)
    const url = `${restored.baseUrl}/api/reader/${x.packet.id}`
    const state = await (await fetch(url)).json()
    expect(state).toEqual(current)
    expect(JSON.stringify(state)).not.toContain('SECRET-SOURCE')
    const stored = await x.stored()
    expect(stored.firstExposure).toHaveLength(1)
    expect(stored.events).toHaveLength(2)
  })

  it('keeps the filesystem/key endpoints private and rejects a second writer', async () => {
    const x = await setup()
    for (const path of [`/public/${x.packet.id}.json`, `/private/${x.packet.id}.key.json`, '/private/registration.json']) {
      const r = await fetch(x.running.baseUrl + path)
      expect(r.status).toBe(404)
      assertNoKey(await r.json())
    }
    await expect(startReaderStudyServer({ runDirectory: x.directory, html: x.html })).rejects.toThrow('writer lock')
    const crossorigin = await fetch(x.url, { headers: { origin: 'https://unrelated.example' } })
    expect(crossorigin.status).toBe(400)
  })

  it('fails closed on corrupt persisted state without revealing later material', async () => {
    const x = await setup()
    await x.post((await x.get()).body, participant)
    const path = join(x.directory, 'private', 'reader-sessions', `${x.packet.id}.json`)
    const changed = await x.stored()
    changed.phase = 'fidelity'
    await writeFile(path, JSON.stringify(changed))
    const r = await x.get()
    expect(r.code).toBe(400)
    expect(JSON.stringify(r.body)).not.toContain('SECRET-SOURCE')
    assertNoKey(r.body)
  })

  it('does not expose private parser diagnostics when an operator-side key is corrupt', async () => {
    const x = await setup()
    await writeFile(join(x.directory, 'private', `${x.packet.id}.key.json`), 'SECRET-BASELINE-LABEL invalid JSON')
    const response = await x.get()
    expect(response.code).toBe(400)
    assertNoKey(response.body)
    expect(JSON.stringify(response.body)).not.toContain(x.directory)
  })
})
