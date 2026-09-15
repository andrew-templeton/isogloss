#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { resolve, join } from 'node:path'
import { stdin, stdout } from 'node:process'
import { randomInt, randomUUID } from 'node:crypto'
import { registerReaderStudy, prepareReaderPacket, assessReaderStudy } from '../../dist/study/reader.js'
import { renderReaderGame } from './reader-html.mjs'

const read = async path => JSON.parse(await readFile(path, 'utf8'))
const write = async (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
const [command, ...args] = process.argv.slice(2)

if (command === 'register') {
  const [specPath, outputPath] = args
  if (!specPath || !outputPath) throw new Error('register requires spec.json and a NEW output directory')
  const spec = await read(specPath)
  const registration = registerReaderStudy(spec.protocol, spec.cases)
  const dir = resolve(outputPath)
  // Exclusive directory creation prevents silently replacing a study after viewing results.
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 })
  for (const child of ['public', 'private', 'responses', 'analyses']) await mkdir(join(dir, child), { mode: 0o700 })
  await write(join(dir, 'private', 'registration.json'), registration)
  if (spec.trustedPresentationDigests !== undefined) {
    if (!Array.isArray(spec.trustedPresentationDigests) || !spec.trustedPresentationDigests.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw new Error('Invalid explicit trusted presentation list')
    await write(join(dir, 'private', 'trusted-presentations.json'), spec.trustedPresentationDigests)
  }
  const { protocol } = registration
  await write(join(dir, 'public', 'registration-commitment.json'), {
    schemaVersion: 1, id: registration.id, digest: registration.digest,
    mode: protocol.mode, audience: protocol.audience, scope: protocol.scope,
    samplingFrame: protocol.samplingFrame, recruitment: protocol.recruitment,
    plannedParticipants: protocol.plannedParticipants, plannedCases: protocol.plannedCases,
    criteria: protocol.criteria, alpha: protocol.alpha, exclusions: protocol.exclusions,
    note: 'Record this digest before collection. A local timestamp or digest alone does not prove preregistration.',
  })
  const assignments = Array.from({ length: protocol.plannedParticipants }, (_, index) => index < protocol.plannedParticipants / 2 ? 'baseline' : 'candidate')
  for (let index = assignments.length - 1; index > 0; index--) { const other = randomInt(index + 1); [assignments[index], assignments[other]] = [assignments[other], assignments[index]] }
  for (let index = 0; index < protocol.plannedParticipants; index++) {
    const { packet, answerKey } = prepareReaderPacket(registration, protocol.assignment ? { firstCondition: assignments[index] } : {})
    await write(join(dir, 'public', `${packet.id}.json`), packet)
    await write(join(dir, 'private', `${packet.id}.key.json`), answerKey)
    if (!packet.trials.some(trial => trial.presentation)) await writeFile(join(dir, 'public', `${packet.id}.html`), renderReaderGame(packet), { flag: 'wx', mode: 0o600 })
  }
  console.log(`Registered ${registration.digest}; ${protocol.plannedParticipants} individual packets in ${join(dir, 'public')}.`)
  console.log('Serve with tools/studies/serve-reader.mjs and give each reader one session URL. Local packets expose all materials; standalone text HTML is exploratory fallback only. Keep packets, private keys, responses and analyses on the operator side.')
} else if (command === 'play') {
  const [packetPath, responsePath] = args
  if (!packetPath || !responsePath) throw new Error('play requires packet.json and a NEW response.json path')
  const packet = await read(packetPath)
  if (packet.trials.some(trial => trial.presentation)) throw new Error('Rendered reader studies require the staged browser player; terminal text cannot validate the registered surface.')
  const terminal = createInterface({ input: stdin, output: stdout })
  const ask = async question => {
    for (;;) { const answer = (await terminal.question(question)).trim(); if (answer) return answer }
  }
  const choose = async (question, choices) => {
    for (;;) { const answer = await ask(`${question} [${choices.join(' / ')}]: `); if (choices.includes(answer)) return answer }
  }
  const response = { schemaVersion: 1, packetId: packet.id, packetDigest: packet.digest, firstExposure: [], comparisons: [], additionalCost: {} }
  try {
    console.log(packet.instructions)
    response.participant = {
      id: await ask('Pseudonymous participant ID (do not enter a legal name): '), kind: 'human',
      background: await ask(`Brief relevant background (${packet.audience.background}): `),
      eligibility: [], previouslySawMaterials: false,
    }
    for (const requirement of packet.audience.eligibility) response.participant.eligibility.push(await choose(requirement, ['yes', 'no']) === 'yes')
    response.participant.previouslySawMaterials = await choose('Have you previously inspected these passages, another packet, or the answers?', ['yes', 'no']) === 'yes'
    for (const trial of packet.trials) {
      const started = performance.now()
      console.log(`\n${trial.instruction}\n\n${trial[trial.first]}\n`)
      const answers = {}
      for (const task of trial.tasks) {
        if (task.kind === 'choice') answers[task.id] = await choose(task.prompt, [...task.choices, 'cannot-judge'])
        else for (;;) {
          const raw = await ask(`${task.prompt} (${task.unit}; number or cannot-judge): `)
          if (raw === 'cannot-judge') { answers[task.id] = raw; break }
          const value = Number(raw)
          if (Number.isFinite(value)) { answers[task.id] = { value, unit: task.unit }; break }
        }
      }
      const effort = Number(await choose('Mental effort: 1 very low, 7 very high', ['1', '2', '3', '4', '5', '6', '7']))
      const elapsedSeconds = (performance.now() - started) / 1000
      response.firstExposure.push({ trialId: trial.id, side: trial.first, answers, elapsedSeconds, effort })
    }
    // Lock first-exposure answers before another condition or source is displayed.
    await write(`${responsePath}.first-exposure.json`, response)
    for (const trial of packet.trials) {
      const started = performance.now()
      console.log(`\n${trial.instruction}\n\nA: ${trial.A}\n\nB: ${trial.B}\n`)
      const preference = await choose('Which better supports the requested task?', ['A', 'B', 'tie', 'cannot-judge'])
      console.log(`\nSOURCE: ${trial.source}\n`)
      const fidelity = {}
      for (const c of trial.commitments) {
        console.log(`Commitment: ${c.statement}`)
        fidelity[c.id] = {}
        for (const s of ['A', 'B']) fidelity[c.id][s] = await choose(`Does ${s} preserve this commitment?`, ['preserved', 'changed-or-missing', 'cannot-judge'])
      }
      response.comparisons.push({ trialId: trial.id, preference, fidelity, elapsedSeconds: (performance.now() - started) / 1000 })
    }
    await write(responsePath, response)
    console.log(`Saved ${responsePath}. Answers remain blinded until operator assessment.`)
  } finally { terminal.close() }
} else if (command === 'assess') {
  const [runPath, usePath] = args
  if (!runPath || !usePath) throw new Error('assess requires run directory and evidence-use.json')
  const dir = resolve(runPath)
  const registration = await read(join(dir, 'private', 'registration.json'))
  const suppliedUse = await read(usePath)
  const previous = (await readdir(join(dir, 'analyses'))).filter(f => f.endsWith('.json')).length
  // Local record prevents an accidental second first-look claim. It is not an adversarial anti-deletion ledger.
  const use = { ...suppliedUse, priorAnalyses: Math.max(previous, suppliedUse.priorAnalyses) }
  const sessions = []
  for (const filename of (await readdir(join(dir, 'responses'))).filter(f => f.endsWith('.json') && !f.endsWith('.first-exposure.json'))) {
    const response = await read(join(dir, 'responses', filename))
    if (typeof response.packetId !== 'string' || !/^[a-f0-9-]+$/.test(response.packetId)) throw new Error('Malformed response packet ID')
    sessions.push({ response,
      packet: await read(join(dir, 'public', `${response.packetId}.json`)),
      answerKey: await read(join(dir, 'private', `${response.packetId}.key.json`)),
    })
  }
  const result = assessReaderStudy(registration, sessions, use)
  await write(join(dir, 'analyses', `${randomUUID()}.json`), result)
  // The full record contains pseudonymous rows/background; the console summary omits them.
  const { participantRows: _rows, presentationConditions: _views, ...summary } = result
  console.log(JSON.stringify(summary, null, 2))
} else {
  throw new Error('Commands: register <spec.json> <new-run-dir>; play <packet.json> <new-response.json>; assess <run-dir> <evidence-use.json>')
}
