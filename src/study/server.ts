import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ReaderResponseSchema, studyDigest, validateReaderPacket, validateReaderResponse,
  type ReaderAnswerKey, type ReaderPacket, type ReaderResponse,
} from './reader.js'
import { presentationCsp, ReaderPresentationViewSchema, type ReaderPresentationView } from './presentation.js'

type Phase = 'intro' | 'first-exposure' | 'preference' | 'fidelity' | 'complete'
interface SessionState {
  schemaVersion: 1; packetDigest: string; revision: number; phase: Phase; index: number;
  phaseStartedAt: number; participant: ReaderResponse['participant'] | null;
  firstExposure: ReaderResponse['firstExposure']; comparisons: ReaderResponse['comparisons'];
  pendingPreference: ReaderResponse['comparisons'][number]['preference'] | null;
  pendingPreferenceSeconds: number;
  presentationViews?: ReaderPresentationView[];
  events: { revision: number; phase: Phase; index: number; recordedAt: number; responseDigest: string }[];
  digest: string;
}
const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T
function requireThat(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message) }
const unsigned = (state: SessionState): Omit<SessionState, 'digest'> => {
  const { digest: _digest, ...body } = state
  return body
}
async function atomicWrite(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync() }
  finally { await handle.close() }
  await rename(temp, path)
  const directory = await open(resolve(path, '..'), 'r')
  try { await directory.sync() } finally { await directory.close() }
}

function firstPhasePayload(packet: ReaderPacket, state: SessionState) {
  const base = { schemaVersion: 1, packetId: packet.id, packetDigest: packet.digest, studyDigest: packet.studyDigest,
    revision: state.revision, phase: state.phase, index: state.index, totalCases: packet.trials.length }
  if (state.phase === 'intro') return { ...base, audience: packet.audience,
    instructions: 'Answer the assigned text tasks first. Alternative versions and source material are withheld until the server records the preceding phase. Use a pseudonym; your answers remain private with the operator.' }
  if (state.phase === 'complete') return { ...base, downloadPath: `/api/reader/${packet.id}/response` }
  const trial = packet.trials[state.index]!
  const surface = (s: 'A' | 'B') => {
    const presentation = trial.presentation![s]
    return { id: presentation.id, htmlDigest: presentation.htmlDigest, expectedViewports: presentation.expectedViewports,
      url: `/api/reader/${packet.id}/presentation/${trial.id}/${s}` }
  }
  if (state.phase === 'first-exposure') return { ...base, trial: {
    id: trial.id, instruction: trial.instruction, ...(trial.presentation ? { presentation: surface(trial.first) } : { text: trial[trial.first] }), side: trial.first, tasks: trial.tasks,
  } }
  if (state.phase === 'preference') return { ...base, trial: {
    id: trial.id, instruction: trial.instruction, ...(trial.presentation ? { presentation: { A: surface('A'), B: surface('B') } } : { A: trial.A, B: trial.B }),
  } }
  return { ...base, trial: {
    id: trial.id, instruction: trial.instruction, ...(trial.presentation ? { presentation: { A: surface('A'), B: surface('B') } } : { A: trial.A, B: trial.B }),
    source: trial.source, commitments: trial.commitments,
  } }
}

function asResponse(packet: ReaderPacket, state: SessionState): ReaderResponse {
  requireThat(state.participant, 'Participant has not started')
  return { schemaVersion: 1, packetId: packet.id, packetDigest: packet.digest, participant: state.participant,
    firstExposure: state.firstExposure, comparisons: state.comparisons, additionalCost: {},
    ...(state.presentationViews ? { presentationViews: state.presentationViews } : {}) }
}

/** One process owns this run directory. Phase transitions are persisted before later material is returned. */
export async function startReaderStudyServer(options: { runDirectory: string; html: string; hostname?: string; port?: number; trustedPresentationDigests?: readonly string[] }) {
  const directory = resolve(options.runDirectory)
  const trustedPresentations = new Set(options.trustedPresentationDigests ?? [])
  requireThat([...trustedPresentations].every(value => /^[a-f0-9]{64}$/.test(value)), 'Trusted presentation digests must be SHA-256 identities')
  const registration = await readJson<{ digest: string }>(join(directory, 'private', 'registration.json'))
  const sessionsDirectory = join(directory, 'private', 'reader-sessions')
  await mkdir(sessionsDirectory, { recursive: true, mode: 0o700 })
  const lockPath = join(sessionsDirectory, 'writer.lock')
  const lock = await open(lockPath, 'wx', 0o600).catch(() => { throw new Error('Reader run already has a writer lock. Stop its server first; after a crash, verify it is stopped before removing the stale lock.') })
  await lock.writeFile(JSON.stringify({ pid: process.pid, id: randomUUID() }) + '\n')
  await lock.sync()
  const queues = new Map<string, Promise<unknown>>()
  const serialized = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const previous = queues.get(id) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    queues.set(id, next)
    try { return await next } finally { if (queues.get(id) === next) queues.delete(id) }
  }
  const session = async (id: string) => {
    requireThat(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id), 'Unknown reader session')
    const packet = await readJson<ReaderPacket>(join(directory, 'public', `${id}.json`))
    const key = await readJson<ReaderAnswerKey>(join(directory, 'private', `${id}.key.json`))
    validateReaderPacket(packet, key)
    requireThat(packet.trials.every(trial => !trial.presentation || Object.values(trial.presentation).every(presentation => trustedPresentations.has(presentation.htmlDigest))), 'This run requires explicit operator trust for its presentation templates')
    requireThat(key.registration.digest === registration.digest, 'Packet belongs to another registered study')
    const path = join(sessionsDirectory, `${id}.json`)
    let state: SessionState
    try {
      state = await readJson<SessionState>(path)
      requireThat(state.schemaVersion === 1 && state.packetDigest === packet.digest && state.digest === studyDigest(unsigned(state)), 'Stored reader state is incompatible or corrupt')
      requireThat(['intro', 'first-exposure', 'preference', 'fidelity', 'complete'].includes(state.phase) &&
        Number.isSafeInteger(state.revision) && state.revision >= 0 && Number.isSafeInteger(state.index) &&
        state.index >= 0 && state.index < packet.trials.length, 'Invalid stored reader phase')
      requireThat(state.events.length === state.revision, 'Reader event history is incomplete')
      if (state.participant) validateReaderResponse(packet, key, asResponse(packet, state))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const body = { schemaVersion: 1 as const, packetDigest: packet.digest, revision: 0, phase: 'intro' as const, index: 0,
        phaseStartedAt: Date.now(), participant: null, firstExposure: [], comparisons: [], pendingPreference: null, pendingPreferenceSeconds: 0, events: [] }
      state = { ...body, digest: studyDigest(body) }
    }
    return { packet, key, state, path }
  }
  const publishCompleted = async (packet: ReaderPacket, key: ReaderAnswerKey, state: SessionState) => {
    const response = validateReaderResponse(packet, key, asResponse(packet, state))
    const path = join(directory, 'responses', `${packet.id}.json`)
    try {
      requireThat(studyDigest(await readJson(path)) === studyDigest(response), 'An incompatible completed response already exists')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // The run has a single writer and each session is serialized. An atomic
      // publication avoids leaving a partial final JSON if the process dies.
      await atomicWrite(path, response)
    }
    return response
  }

  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    res.end(JSON.stringify(body))
  }
  const requestBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 'Expected application/json')
    let data = ''
    for await (const chunk of req) { data += String(chunk); requireThat(Buffer.byteLength(data) <= 1024 * 1024, 'Reader submission too large') }
    const parsed: unknown = JSON.parse(data)
    requireThat(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'Submission must be an object')
    return parsed as Record<string, unknown>
  }
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
      const htmlMatch = /^\/reader\/([a-f0-9-]+)$/.exec(url.pathname)
      if (req.method === 'GET' && htmlMatch) {
        await serialized(htmlMatch[1]!, () => session(htmlMatch[1]!))
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'" })
        res.end(options.html)
        return
      }
      const presentationRoute = /^\/api\/reader\/([a-f0-9-]+)\/presentation\/([a-f0-9-]+)\/(A|B)$/.exec(url.pathname)
      if (req.method === 'GET' && presentationRoute) {
        await serialized(presentationRoute[1]!, async () => {
          const { packet, state } = await session(presentationRoute[1]!)
          const trial = packet.trials[state.index]!
          const selectedSide = presentationRoute[3] as 'A' | 'B'
          requireThat(trial.id === presentationRoute[2] && trial.presentation &&
            (state.phase === 'first-exposure' && selectedSide === trial.first || state.phase === 'preference' || state.phase === 'fidelity'), 'Presentation unavailable at this phase')
          const presentation = trial.presentation[selectedSide]
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
            'content-security-policy': presentationCsp(presentation), 'referrer-policy': 'no-referrer' })
          res.end(presentation.html)
        })
        return
      }
      const api = /^\/api\/reader\/([a-f0-9-]+)(\/response)?$/.exec(url.pathname)
      if (!api || !['GET', 'POST'].includes(req.method ?? '')) { json(res, 404, { error: 'Not found' }); return }
      if (req.headers.origin) requireThat(req.headers.origin === `http://${req.headers.host}`, 'Cross-origin reader requests are not supported')
      const id = api[1]!
      const body = req.method === 'POST' ? await requestBody(req) : null
      await serialized(id, async () => {
        const { packet, key, state, path } = await session(id)
        if (api[2]) {
          requireThat(req.method === 'GET' && state.phase === 'complete', 'Response is available only after all phases are recorded')
          const response = await publishCompleted(packet, key, state)
          res.setHeader('content-disposition', `attachment; filename="${id}.reader-response.json"`)
          json(res, 200, response)
          return
        }
        if (!body) {
          if (state.phase === 'complete') await publishCompleted(packet, key, state)
          json(res, 200, firstPhasePayload(packet, state))
          return
        }
        requireThat(body['revision'] === state.revision && body['phase'] === state.phase, 'Stale, replayed or out-of-order reader submission')
        requireThat(Object.keys(body).every(k => ['revision', 'phase', 'answer', 'presentationViews'].includes(k)), 'Unknown submission field')
        const answer = body['answer']
        const now = Date.now()
        const elapsedSeconds = Math.max(0, now - state.phaseStartedAt) / 1000
        const next = structuredClone(state)
        if (body['presentationViews'] !== undefined) {
          requireThat(Array.isArray(body['presentationViews']) && body['presentationViews'].length <= 100, 'Invalid presentation openings')
          const views = body['presentationViews'].map(value => ReaderPresentationViewSchema.parse(value))
          const trial = packet.trials[state.index]!
          requireThat(trial.presentation && views.every(view => view.phase === state.phase && view.trialId === trial.id &&
            view.presentationDigest === trial.presentation?.[view.side].htmlDigest &&
            (state.phase !== 'first-exposure' || view.side === trial.first)), 'Presentation opening differs from the current phase')
          next.presentationViews = [...(state.presentationViews ?? []), ...views]
        }
        if (state.phase === 'intro') {
          next.participant = ReaderResponseSchema.shape.participant.parse(answer)
          requireThat(next.participant.eligibility.length === packet.audience.eligibility.length, 'Incomplete eligibility answers')
          next.phase = 'first-exposure'
        } else if (state.phase === 'first-exposure') {
          const trial = packet.trials[state.index]!
          requireThat(answer !== null && typeof answer === 'object' && !Array.isArray(answer), 'Expected task answer record')
          requireThat(Object.keys(answer).every(k => ['answers', 'effort'].includes(k)), 'Unknown task submission field')
          const row = ReaderResponseSchema.shape.firstExposure.element.parse({ trialId: trial.id, side: trial.first,
            ...(answer as object), elapsedSeconds })
          requireThat(row.trialId === trial.id && row.side === trial.first && Object.keys(row.answers).length === trial.tasks.length,
            'Answer every registered task in the assigned condition')
          next.firstExposure.push(row)
          validateReaderResponse(packet, key, asResponse(packet, next))
          if (state.index + 1 === packet.trials.length) { next.phase = 'preference'; next.index = 0 }
          else next.index++
        } else if (state.phase === 'preference') {
          const trial = packet.trials[state.index]!
          requireThat(!trial.presentation || ['A', 'B'].every(s => next.presentationViews?.some(view => view.trialId === trial.id && view.phase === 'preference' && view.side === s)), 'View both presentations before recording preference')
          next.pendingPreference = ReaderResponseSchema.shape.comparisons.element.shape.preference.parse(answer)
          next.pendingPreferenceSeconds = elapsedSeconds
          next.phase = 'fidelity'
        } else if (state.phase === 'fidelity') {
          const trial = packet.trials[state.index]!
          const fidelity = ReaderResponseSchema.shape.comparisons.element.shape.fidelity.parse(answer)
          requireThat(Object.keys(fidelity).length === trial.commitments.length, 'Answer every source commitment')
          next.comparisons.push({ trialId: trial.id, preference: next.pendingPreference!, fidelity,
            elapsedSeconds: elapsedSeconds + next.pendingPreferenceSeconds })
          validateReaderResponse(packet, key, asResponse(packet, next))
          next.pendingPreference = null
          next.pendingPreferenceSeconds = 0
          if (state.index + 1 === packet.trials.length) next.phase = 'complete'
          else { next.phase = 'preference'; next.index++ }
        } else throw new Error('Completed responses cannot be changed')
        if (next.participant) validateReaderResponse(packet, key, asResponse(packet, next))
        next.revision++
        next.phaseStartedAt = now
        next.events.push({ revision: next.revision, phase: state.phase, index: state.index, recordedAt: now,
          responseDigest: studyDigest(body['presentationViews'] === undefined ? answer : { answer, presentationViews: body['presentationViews'] }) })
        next.digest = studyDigest(unsigned(next))
        // This awaited fsync/rename is the reveal boundary. Failures never return the next phase.
        await atomicWrite(path, next)
        if (next.phase === 'complete') await publishCompleted(packet, key, next)
        json(res, 200, firstPhasePayload(packet, next))
      })
    })().catch(error => {
      // Do not disclose private filesystem paths, key content or labels in an error response.
      const code = (error as NodeJS.ErrnoException).code
      json(res, code === 'ENOENT' ? 404 : 400, { error: code === 'ENOENT' ? 'Unknown reader session'
        : 'Reader request could not be recorded. Refresh the page and try again.' })
    })
  })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await new Promise<void>((done, reject) => { server.close(error => error ? reject(error) : done()); server.closeIdleConnections() })
    await Promise.allSettled([...queues.values()])
    await lock.close()
    await unlink(lockPath)
  }
  try {
    await new Promise<void>((done, reject) => {
      server.once('error', reject)
      server.listen(options.port ?? 0, options.hostname ?? '127.0.0.1', done)
    })
  } catch (error) { await lock.close(); await unlink(lockPath); throw error }
  const address = server.address()
  requireThat(address && typeof address === 'object', 'Server address unavailable')
  return { server, close, baseUrl: `http://${options.hostname ?? '127.0.0.1'}:${address.port}` }
}
