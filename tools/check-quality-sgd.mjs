#!/usr/bin/env node
/** Explicit optional-host conformance. Run against a separately installed host public entry. */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { isoglossModule } from 'isogloss/quality-sgd'

const hostEntry = process.argv[2]
if (!hostEntry) throw new Error('Supply the installed Quality-SGD public entry, e.g. node_modules/quality-gate-sgd/dist/index.js')
const imported = await import(pathToFileURL(resolve(hostEntry)).href)
const host = imported.v2 ?? imported
const available = { schemas: ['quality-sgd.text@1'], capabilities: ['audience-lexicon'] }
const context = (text, suppliedAvailable = available) => ({
  artifact: { id: 'proposal', digest: host.digest({ text }), data: { text } },
  environmentDigest: host.digest({ audience: 'business-reader-v1', scope: 'public-example' }), available: suppliedAvailable,
})
const language = isoglossModule({ terms: ['quadrature'], cap: 1, foldWords: 180, audienceId: 'business-reader-v1', scope: 'public-example' })
const assertion = language.assertions[0]
assert.equal(host.evaluatorIdentity(assertion.contract), assertion.contract.evaluatorDigest)
assert.equal(host.assertionStatement(assertion.card), assertion.contract.statementDigest)
host.validateAssertionContract(assertion.contract)
let dispatches = 0
const instrumented = { ...language, assertions: [{ ...assertion, evaluate(c) { dispatches++; return assertion.evaluate(c) } }] }
const gate = host.compileGate([instrumented], ['isogloss'], { required: ['isogloss.text-folds'], advisory: [] })
assert.equal((await host.evaluateGate(gate, context('Quadrature.'), new host.BudgetLedger({ evaluations: 1 }))).status, 'pass')
const failed = await host.evaluateGate(gate, context('Quadrature across 12 scenarios.'), new host.BudgetLedger({ evaluations: 1 }))
assert.equal(failed.status, 'fail')
assert.equal(failed.results[0].loss.lower, 1)
assert.equal(dispatches, 2)
const unavailableInputs = [
  context('Readable prose.', { schemas: ['quality-sgd.text@2'], capabilities: ['audience-lexicon'] }),
  context('Readable prose.', { schemas: ['another.text@1'], capabilities: ['audience-lexicon'] }),
  context('Readable prose.', { schemas: [], capabilities: ['audience-lexicon'] }),
  context('Readable prose.', { schemas: ['quality-sgd.text@1'], capabilities: [] }),
  context(''), context(42),
  { ...context('Readable prose.'), artifact: { id: 'missing', digest: host.digest({}), data: {} } },
]
for (const input of unavailableInputs) {
  const ledger = new host.BudgetLedger({ evaluations: 1 })
  const result = await host.evaluateGate(gate, input, ledger)
  assert.equal(result.status, 'unavailable')
  assert.equal(result.results[0].status, 'unavailable')
  assert.equal(Object.values(ledger.snapshot().spent).reduce((a, b) => a + b, 0), 0)
  assert.equal(dispatches, 2, 'Malformed/missing/version-incompatible inputs must not dispatch or spend')
}
const discovery = host.discoverAssertions([language], available)
assert.equal(discovery[0].declaredCompatible, true)
assert.equal(host.discoverAssertions([language], unavailableInputs[0].available)[0].declaredCompatible, false)

for (const changes of [{ cap: 2 }, { audienceId: 'different-reader' }, { scope: 'different-scope' }, { terms: ['posterior'] }]) {
  const changed = isoglossModule({ terms: ['quadrature'], cap: 1, foldWords: 180, audienceId: 'business-reader-v1', scope: 'public-example', ...changes })
  assert.notEqual(changed.assertions[0].contract.evaluatorDigest, assertion.contract.evaluatorDigest)
  assert.notEqual(host.compileGate([changed], ['isogloss'], gate.policy).digest, gate.digest)
}
const changedCost = isoglossModule({ terms: ['quadrature'], cap: 1, foldWords: 180, audienceId: 'business-reader-v1', scope: 'public-example' }, { evaluations: 2 })
assert.notEqual(changedCost.assertions[0].contract.evaluatorDigest, assertion.contract.evaluatorDigest)

// A source/card version label cannot carry old qualification across a semantic change.
const stale = structuredClone({ card: assertion.card, contract: changedCost.assertions[0].contract })
stale.card.calibration = {
  status: 'qualified', evidence: ['test-only-old-identity'], scope: 'test-only',
  evaluatorDigest: assertion.contract.evaluatorDigest,
  applicabilityDigest: host.digest(assertion.contract.applicability),
}
assert.throws(() => host.compileGate([{ ...language, assertions: [{ ...stale, evaluate: assertion.evaluate }] }], ['isogloss'], gate.policy), /Qualification must bind/)

// Typed upstream input becomes unavailable before dispatch; dependent work stays blocked.
let downstreamDispatches = 0
const upstreamId = 'fixture.input-ready'
const upstreamCard = {
  ...assertion.card, id: upstreamId, path: ['structure', 'syntax'], claim: 'The prerequisite fixture has a true readiness flag.',
  guarantees: ['The supplied readiness flag is true.'], requires: [],
}
const upstream = host.defineAssertion({ card: upstreamCard,
  implementation: { id: 'conformance-only', version: '1', digest: host.digest('fixture implementation') },
  configuration: {}, applicability: 'Conformance fixture only',
  input: host.bindInput({ schemaId: 'fixture.ready', schemaVersion: '1', schema: host.schema.boolean(), path: ['ready'] }),
  async evaluate() { return { status: 'pass', findings: [], evidence: ['fixture-ready'], actualCost: { evaluations: 1 } } },
})
const downstreamCard = { ...assertion.card, requires: [upstreamId] }
const downstreamBody = { ...assertion.contract, statementDigest: host.assertionStatement(downstreamCard) }
const downstream = { card: downstreamCard, contract: { ...downstreamBody, evaluatorDigest: host.evaluatorIdentity(downstreamBody) },
  evaluate(c) { downstreamDispatches++; return assertion.evaluate(c) } }
const conjunction = host.compileGate([{ id: 'prerequisite-composition', version: '1', includes: [], assertions: [upstream, downstream] }],
  ['prerequisite-composition'], gate.policy)
const blocked = await host.evaluateGate(conjunction, context('Readable prose.'), new host.BudgetLedger({ evaluations: 2 }))
assert.equal(blocked.status, 'unavailable')
assert.equal(blocked.results.find(r => r.assertionId === 'isogloss.text-folds').reasonCode, 'prerequisite-blocked')
assert.equal(downstreamDispatches, 0)
console.log(JSON.stringify({ status: 'passed', strictProtocol: assertion.contract.protocol,
  evaluatorDigest: assertion.contract.evaluatorDigest, positiveCases: 1, negativeCases: 1,
  zeroDispatchInputFailures: unavailableInputs.length, identityChanges: 5, staleQualificationRejected: true,
  prerequisiteBlocking: true, scope: 'Installed protocol conformance only; no reader or semantic qualification.' }, null, 2))
