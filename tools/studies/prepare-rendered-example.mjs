#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { studyDigest, registerReaderStudy } from '../../dist/study/reader.js'
import { bindRenderedPresentation } from './rendered-presentation.mjs'

const [fixturePath, outputPath, optionalHostIdentities] = process.argv.slice(2)
if (!fixturePath || !outputPath) throw new Error('Usage: prepare-rendered-example.mjs <quality-sgd-root>/examples/v2/rendered/fixture.mjs <new-spec.json> [host-identities.json]')
const fixtureUrl = pathToFileURL(resolve(fixturePath))
const { fixtureHtml, inventory, data } = await import(fixtureUrl.href)
const templateDigest = studyDigest(await readFile(fixtureUrl, 'utf8'))
const bridgeDigest = studyDigest(await readFile(new URL('./rendered-presentation.mjs', import.meta.url), 'utf8'))
const template = { id: 'quality-sgd-public-business-fixture', version: '1', implementationDigest: studyDigest({ templateDigest, bridgeDigest }) }
const baseline = bindRenderedPresentation(fixtureHtml('baseline'), template)
const candidate = bindRenderedPresentation(fixtureHtml('improved'), template)
const hostIdentities = optionalHostIdentities ? JSON.parse(await readFile(optionalHostIdentities, 'utf8')) : null
const source = inventory.map(item => item.text).join('\n')
const audience = { id: 'business-decision-makers-without-technical-jargon', background: 'Business decision-makers unfamiliar with technical jargon',
  eligibility: ['I make or advise business decisions.', 'Technical data/ML jargon is not part of my everyday fluency.'] }
const scope = 'Exploratory first-exposure comparison of two current interactive layouts of one invented business case. Comprehension is compared between readers assigned one version; preference and source-visible fidelity are separate later observations. Actual iframe dimensions are recorded. No human superiority, general reader calibration, or composition qualification is established by preparation or browser tests.'
const armIdentity = (surface, configuration, arm) => ({ protocol: 'rendered-reader-surface/v1', implementationDigest: template.implementationDigest,
  configurationDigest: studyDigest({ configuration, surfaceDigest: surface.htmlDigest, hostEvidence: hostIdentities ? studyDigest(hostIdentities) : null }), scopeDigest: studyDigest({ audience, scope, source }),
  ...(hostIdentities?.[arm] ? { qualitySgd: hostIdentities[arm] } : {}) })
const number = (id, prompt, answer, unit, sourceRationale) => ({ id, prompt, kind: 'number', answer, unit, absoluteTolerance: 0, sourceRationale })
const choice = (id, prompt, choices, answer, sourceRationale) => ({ id, prompt, kind: 'choice', choices, answer, sourceRationale })
const keep = (id, statement) => ({ id, statement, baseline: 'preserved', candidate: 'preserved', sourceRationale: 'Both generated fixture layouts contain this source commitment, including available disclosures. This proposed reference label was drafted by the coding assistant and is not independently adjudicated.' })
const protocol = {
  schemaVersion: 1, id: 'rendered-business-reader-pilot', version: '2', mode: 'exploratory', assignment: 'between-participant-single-case',
  audience, scope, samplingFrame: 'Twelve eligible business decision-makers recruited by the operator; no representative population sample is claimed.',
  recruitment: 'No third parties have been contacted. One randomly assigned private session per reader; six baseline-first and six candidate-first, assigned before collection.',
  plannedParticipants: 12, plannedCases: 1, unitOfIndependence: 'participant', alpha: 0.05,
  criteria: { minimumComprehensionGain: 0.1, minimumPreferenceGain: 0.1, maximumCandidateFidelityFailure: 0.05 },
  decisionCosts: { unit: 'operator-declared-pilot-points', incorrectTaskAnswer: 1, fidelityFailure: 5, readerSecond: 0.001 },
  baseline: { label: 'Current overloaded fixture layout', identity: armIdentity(baseline, 'baseline', 'baseline'), generationCost: { renderer_invocations: 1 } },
  candidate: { label: 'Current progressive-disclosure fixture layout', identity: armIdentity(candidate, 'improved', 'candidate'), generationCost: { renderer_invocations: 1 } },
  exclusions: ['Models and browser/test actors are excluded from human evidence.', 'Readers who previously saw this case, another packet, or answer keys are excluded.',
    'First exposure uses one surface only; repeating this same source in a second first-exposure trial would contaminate recall.',
    'Record all observed viewport changes; a mismatched viewport is not evidence for an unobserved target viewport.',
    'Task and fidelity reference labels remain model-authored and unreviewed; this exploratory registration cannot qualify human or composed-gate claims.'],
}
const cases = [{ id: 'invented-ten-store-pilot', instruction: 'Assess the proposed pilot: recover its value, scope, main conditions, downside, uncertainty and next action.',
  source, baseline: inventory.map(item => item.text).join('\n'), candidate: inventory.map(item => item.text).join('\n'),
  presentation: { baseline, candidate },
  labelProvenance: { kind: 'model-authored', reviewedBeforeCollection: false, description: 'The coding assistant drafted tasks and proposed fidelity labels from the invented fixture source. No independent human reference review or reader ballot exists.' },
  tasks: [
    number('annual-net', 'What is the expected annual net benefit?', data.annualNet, 'USD/year', 'Expected savings minus all-in cost: 120000 − 40000 = 80000 per year.'),
    number('all-in-cost', 'What is the all-in annual cost, including support?', data.annualCost, 'USD/year', 'The stated annual all-in cost is 40000 USD.'),
    number('population', 'How many stores does the annual business case cover?', data.stores, 'stores', 'The denominator is the ten-store population.'),
    number('pilot-duration', 'How long is the required pilot?', data.pilotWeeks, 'weeks', 'The condition specifies a two-week pilot.'),
    number('downside-net', 'In the stated downside case, what is the annual net benefit? Use a negative number for a loss.', data.downsideNet, 'USD/year', '30000 annual savings − 40000 annual cost = −10000 annual net benefit.'),
    choice('condition', 'What condition must be met before proceeding?', ['Matching product records passes the pilot', 'The forecast alone is enough', 'No condition is stated'], 'Matching product records passes the pilot', 'The inventory join means matching product records; it must pass the pilot.'),
    choice('uncertainty', 'What kind of evidence supports the stated savings?', ['A forecast', 'Already measured annual results', 'A guaranteed outcome'], 'A forecast', 'The estimates disclosure explicitly calls savings a forecast, not measured results.'),
    choice('action', 'What is the requested next action?', ['Request pilot review', 'Approve full rollout now', 'Pay the full annual cost immediately'], 'Request pilot review', 'The next-action control says Request pilot review.'),
  ],
  commitments: [
    keep('scope', 'The annual figures cover 10 stores, with expected savings of USD 120000 per year.'),
    keep('cost', 'All-in cost including support is USD 40000 per year; expected annual net benefit is USD 80000.'),
    keep('condition', 'Proceed only after matching product records passes a two-week pilot.'),
    keep('downside', 'If annual savings are USD 30000, the annual net result is a USD 10000 loss.'),
    keep('uncertainty', 'Savings are a forecast, not measured results or a guarantee.'),
    keep('action', 'The next action is to request pilot review, with supporting calculations available.'),
  ],
}]
registerReaderStudy(protocol, cases)
const spec = { protocol, cases, trustedPresentationDigests: [baseline.htmlDigest, candidate.htmlDigest],
  provenance: { fixtureDigest: templateDigest, bridgeDigest, sourceDigest: studyDigest(source),
    hostEvidence: hostIdentities,
    fixtureRepository: 'https://github.com/andrew-templeton/quality-gate-sgd',
    fixturePath: 'examples/v2/rendered/fixture.mjs',
    hostCompositionStatus: hostIdentities ? 'Explicit supplied full host evaluator/composition identities bound in arm identities.' : 'No host evaluator/composition identity supplied. This registration binds current presentation bytes only and does not qualify a composed gate.',
    costs: 'Two actual fixture renderer invocations are counted. Editing, model tokens, currency, machine costs and reader effort have not been measured.',
    privacy: 'Run directories, participant IDs, answers, keys, views and analyses stay private by default. Browser actors must be marked test.' } }
await writeFile(resolve(outputPath), JSON.stringify(spec, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ specification: resolve(outputPath), sourceDigest: spec.provenance.sourceDigest,
  baselinePresentationDigest: baseline.htmlDigest, candidatePresentationDigest: candidate.htmlDigest, plannedReaders: 12, realBallots: 0,
  hostCompositionStatus: spec.provenance.hostCompositionStatus }, null, 2))
