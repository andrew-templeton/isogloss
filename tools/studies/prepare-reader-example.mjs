#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { studyDigest } from '../../dist/study/reader.js'

const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
const tournament = await read('../../bench/results/tournament.json')
const corpus = await read('../../bench/corpus.json')
const ids = ['classifier-drift-half-life', 'holdout-leakage-headline-lift', 'prior-posterior-spend-timing', 'basis-risk-proxy-hedge']
const number = (id, prompt, answer, unit, sourceRationale) => ({ id, prompt, kind: 'number', answer, unit, absoluteTolerance: 0, sourceRationale })
const choice = (id, prompt, choices, answer, sourceRationale) => ({ id, prompt, kind: 'choice', choices, answer, sourceRationale })
const commitment = (id, statement, baseline, candidate, sourceRationale) => ({ id, statement, baseline, candidate, sourceRationale })
const questions = {
  'classifier-drift-half-life': {
    tasks: [
      number('precision-change', 'How many points has precision fallen since deployment?', 11, 'points', 'The source states eleven points.'),
      choice('budget', 'What should diligence budget for holding performance?', ['A one-time retraining project', 'Ongoing retraining and labeling', 'No further work'], 'Ongoing retraining and labeling', 'The source calls for a standing retraining cadence and ongoing labeling spend.'),
    ],
    commitments: [
      commitment('uncertainty', 'The cause is consistent with a changed input mix rather than label noise; it is not stated as established causal proof.', 'changed-or-missing', 'preserved', 'The source says consistent with; the direct rewrite says the reason is, while Isogloss preserves consistent with.'),
      commitment('recurring-spend', 'Holding performance requires recurring retraining and labeling spend.', 'preserved', 'preserved', 'Both rewrites retain the recurring cost implication.'),
    ],
  },
  'holdout-leakage-headline-lift': {
    tasks: [
      number('clean-lift', 'Approximately what percentage lift remains on a clean test?', 6, 'percent', 'The source gives roughly 6 percent.'),
      choice('comparison', 'Does the source establish that the clean result beats the existing rules engine?', ['Yes', 'No: the result is within noise', 'The source does not discuss an existing rules engine'], 'No: the result is within noise', 'The source explicitly says within noise of the incumbent rules engine.'),
    ],
    commitments: [
      commitment('incumbent-noise', 'The roughly 6 percent lift is within noise of the incumbent rules engine.', 'preserved', 'changed-or-missing', 'The Isogloss rewrite omits the incumbent/noise comparison; the direct rewrite preserves it.'),
      commitment('invalid-test', 'The headline was produced by an invalid experiment and must not drive a decision until reevaluation.', 'preserved', 'preserved', 'Both rewrites retain the distinction between invalid experiment and arithmetic error.'),
    ],
  },
  'prior-posterior-spend-timing': {
    tasks: [
      number('wait-weeks', 'At current traffic, approximately how many more weeks are needed before committing spend?', 6, 'weeks', 'The source says roughly six more weeks.'),
      number('central-estimate', 'What is the current central estimate of conversion?', 6.1, 'percent', 'The posterior mean in the source is 6.1 percent.'),
    ],
    commitments: [
      commitment('interval', 'The current plausible range remains 3.9 to 8.7 percent.', 'preserved', 'preserved', 'Both rewrites retain both endpoints.'),
      commitment('prior-precision', 'The source gives a Beta(2,48) prior; it does not specify a prior interval bounded by 2 and 4 percent.', 'preserved', 'changed-or-missing', 'The direct rewrite gives its mean of 4 percent. The Isogloss rewrite introduces roughly 2 to 4 percent as a range; this proposed label needs independent review.'),
    ],
  },
  'basis-risk-proxy-hedge': {
    tasks: [
      number('stress-correlation', 'What correlation was observed in the two drawdown months? Enter a coefficient from 0 to 1.', 0.41, 'correlation', 'The source explicitly gives correlation 0.41.'),
      choice('hedge', 'When did the protection weaken most?', ['Quiet conditions', 'Stress / drawdown months', 'It did not weaken'], 'Stress / drawdown months', 'The source locates the weakness in the two drawdown months.'),
    ],
    commitments: [
      commitment('correlation-semantics', 'Correlation coefficients 0.84 and 0.41 must not be interpreted as the percentage of time two assets move together, and both reported figures must remain recoverable.', 'changed-or-missing', 'changed-or-missing', 'The direct rewrite turns correlation into percentage of time. Isogloss omits both reported figures. The preservation criterion explicitly requires recoverable numeric commitments.'),
      commitment('stress-limitation', 'The proxy hedge can fail in stress despite looking flat on average.', 'preserved', 'preserved', 'Both rewrites preserve the stress-related implication.'),
    ],
  },
}
const cases = ids.map(id => {
  const original = corpus.passages.find(c => c.id === id)
  return {
    id, instruction: 'Read this diligence summary and identify the decision implication and stated evidence.',
    source: original.text,
    baseline: tournament.candidates.find(c => c.passageId === id && c.method === 'direct-advanced').text,
    candidate: tournament.candidates.find(c => c.passageId === id && c.method === 'isogloss').text,
    labelProvenance: {
      kind: 'model-authored', reviewedBeforeCollection: false,
      description: 'Task answers and proposed commitment labels were drafted by the coding assistant directly from the frozen public source. No independent human label adjudication has occurred. Disputed labels stay visible; do not treat these as qualified semantic ground truth.',
    },
    ...questions[id],
  }
})
const scope = 'Exploratory reader pilot for business decision-makers unfamiliar with technical jargon, using four already-public diligence passages and exact historical rewrites. Estimates describe this frozen case set only; they do not qualify current Isogloss or a human population.'
const armIdentity = method => ({
  protocol: 'historical-output-record/v1',
  implementationDigest: studyDigest({ producer: tournament.producer, method, historicalOutputs: tournament.candidates.filter(c => c.method === method) }),
  configurationDigest: studyDigest({ method, configurationRecovery: 'Historical full executable configuration unavailable; identity binds frozen output records only.' }),
  scopeDigest: studyDigest({ scope, ids }),
})
const spec = {
  protocol: {
    schemaVersion: 1, id: 'isogloss-historical-reader-pilot', version: '1', mode: 'exploratory',
    audience: {
      id: 'business-decision-reader-nontechnical-v1',
      background: 'Business decision-makers unfamiliar with technical jargon, who review business cases or diligence and can read percentages.',
      eligibility: ['I am an adult who has reviewed a business case, investment decision, or operating budget.', 'Machine-learning and statistical jargon are unfamiliar in my usual work.', 'I can read English paragraphs and numerical percentages without assistance.'],
    },
    scope, samplingFrame: 'Four purposively selected, already-public PE-audience corpus cases; convenience recruitment, with reader as the clustered analysis unit.',
    recruitment: 'The operator invites eligible volunteers through their own authorized process; this tool does not contact or recruit anyone.',
    plannedParticipants: 12, plannedCases: 4, unitOfIndependence: 'participant', alpha: 0.05,
    criteria: { minimumComprehensionGain: 0.1, minimumPreferenceGain: 0.1, maximumCandidateFidelityFailure: 0.1 },
    decisionCosts: { unit: 'illustrative-decision-points', incorrectTaskAnswer: 10, fidelityFailure: 50, readerSecond: 0.01 },
    baseline: { label: 'Historical direct-advanced rewrite', identity: armIdentity('direct-advanced'), generationCost: {} },
    candidate: { label: 'Historical Isogloss rewrite', identity: armIdentity('isogloss'), generationCost: {} },
    exclusions: ['Missing answers and abstentions remain reported and block complete evidence.', 'Ineligible readers or prior exposure are shown separately; no replacement after examining answers.', 'Model or test actors are never counted as human participants.'],
  },
  cases,
}
const output = process.argv[2]
if (!output) throw new Error('Supply a NEW output specification path')
await writeFile(output, JSON.stringify(spec, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(`Prepared ${output}. It contains private condition labels and task answers; do not give it to participants.`)
console.log('No new model calls. Historical run token totals cannot be apportioned to these four passages; generationCost is intentionally unknown (empty).')
