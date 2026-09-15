#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { studyDigest } from '../../dist/study/reader.js'

const [hostEntry, output] = process.argv.slice(2)
if (!hostEntry || !output) throw new Error('Supply the installed Quality-SGD public entry path and a NEW output.json path')
const host = await import(pathToFileURL(resolve(hostEntry)).href)
const assessVerifierCalibration = host.assessVerifierCalibration ?? host.v2?.assessVerifierCalibration
if (typeof assessVerifierCalibration !== 'function') throw new Error('Host does not expose assessVerifierCalibration')
const read = async file => {
  const contents = await readFile(new URL(`../../${file}`, import.meta.url), 'utf8')
  return { file, contentDigest: createHash('sha256').update(contents).digest('hex'), data: JSON.parse(contents) }
}
const result = await read('bench/results/gate-confirmatory-v3.json')
const corpus = await read('bench/drift-pairs-v3.json')
const tournament = await read('bench/results/tournament.json')
const corpusById = new Map(corpus.data.items.map(c => [c.id, c]))
if (new Set(result.data.rows.map(r => r.id)).size !== result.data.rows.length || result.data.rows.length !== corpus.data.items.length)
  throw new Error('Historical corpus/result IDs are incomplete or repeated')
for (const r of result.data.rows) {
  const source = corpusById.get(r.id)
  if (!source || source.label !== r.label || typeof r.verdict?.carriesTakeaway !== 'boolean') throw new Error('Historical result/label mismatch')
}
const cases = result.data.rows.map(r => ({ id: r.id, label: r.label === 'faithful' ? 'acceptable' : 'unacceptable', verdict: r.verdict.carriesTakeaway ? 'accept' : 'reject' }))
const scope = 'Post-hoc reanalysis of 60 historical model-authored labels and historical source-direct model verdicts, clustered within 10 source passages. Full original executable/configuration identity is not recovered. This evidence does not qualify the current evaluator or human comprehension.'
const protocol = {
  id: 'isogloss-historical-v3-reanalysis', version: '1', mode: 'exploratory',
  evaluatorVersion: `${result.data.judge}:historical-record:${result.contentDigest}`,
  datasetId: `drift-pairs-v3:${corpus.contentDigest}`, scope,
  plannedCases: 60, minimumPerClass: 30, alpha: 0.05,
  maximumFalseAcceptRate: 0.1, maximumFalseRejectRate: 0.1,
}
const evidenceUse = { priorAnalyses: 1, adaptedUsingTheseCases: true, independentUnits: false }
const calculation = assessVerifierCalibration(protocol, cases, evidenceUse)
const byPassage = [...new Set(corpus.data.items.map(c => c.passageId))].map(passageId => {
  const ids = new Set(corpus.data.items.filter(c => c.passageId === passageId).map(c => c.id))
  const subset = cases.filter(c => ids.has(c.id))
  return { passageId, acceptable: subset.filter(c => c.label === 'acceptable').length,
    unacceptable: subset.filter(c => c.label === 'unacceptable').length,
    falseAccepts: subset.filter(c => c.label === 'unacceptable' && c.verdict === 'accept').length,
    falseRejects: subset.filter(c => c.label === 'acceptable' && c.verdict === 'reject').length }
})
const report = {
  schemaVersion: 1, kind: 'historical-verifier-evidence-audit', status: 'exploratory-only',
  protocol, evidenceUse,
  hostEntryDigest: createHash('sha256').update(await readFile(resolve(hostEntry))).digest('hex'),
  sources: [result, corpus, tournament].map(({ file, contentDigest }) => ({ file, contentDigest })),
  labels: { origin: corpus.data.generatedBy, design: corpus.data.design, independentHumanAdjudication: false, disputes: 'The repository README documents contested faithful labels; this reanalysis preserves the frozen labels and does not relabel after inspecting verdicts.' },
  actualHistoricalOutcome: {
    originalUnlockCriterion: result.data.preRegistered.unlockCriterion,
    originalUnlockMet: result.data.preRegistered.unlockMet,
    kappa: result.data.kappa, archivedKappaInterval: result.data.kappaCi,
    acceptable: calculation.acceptable, unacceptable: calculation.unacceptable,
    falseAccepts: calculation.falseAccepts, falseRejects: calculation.falseRejects,
    falseAcceptRate: calculation.falseAcceptRate, falseRejectRate: calculation.falseRejectRate,
    unavailable: calculation.unavailable, missing: calculation.missing,
    scopeValidErrorBounds: null,
  },
  calibrationApiExercise: {
    status: calculation.status, protocolDigest: calculation.protocolDigest, evidenceDigest: calculation.evidenceDigest,
    note: 'The API flags reuse/dependence as exploratory. Its independent-case binomial bounds are intentionally not promoted here because repeated source passages and disputed model labels do not establish those assumptions.',
  },
  byPassage,
  historicalCosts: { verifier: result.data.usage, tournamentByArm: tournament.data.usage,
    note: 'Archived token/call counts, not new execution costs or currency. No reliable allocation to four selected reader-pilot cases is available.' },
  audienceEvidence: { humanTaskAnswers: 0, humanPreferences: 0, tournamentJudge: tournament.data.judge,
    note: 'The tournament is a model role-playing an audience. Bradley-Terry model preference is not measured reader comprehension or operator preference.' },
  nextEvidence: [
    'Collect blinded first-exposure task answers and source/commitment judgments from the specified business-reader population.',
    'Adjudicate reference labels independently before using new held-out cases for current-evaluator calibration.',
    'Freeze the full current evaluator/configuration identity, sample plan, decision costs and evidence-use protocol before evaluating new cases.',
  ],
}
report.evidenceDigest = studyDigest(report)
await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ output, status: report.status, outcome: report.actualHistoricalOutcome, passages: byPassage.length }, null, 2))
