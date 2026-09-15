import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { foldReport } from '../../dist/folds/quanta.js'

const packageVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const requireThat = (condition, message) => {
  if (!condition) throw new Error(message)
}

// These two built files are the current transitive implementation of foldReport.
// Include their content, and this adapter, so a changed development build changes
// the assertion identity even before the package version is incremented.
const implementationDigest = digest([
  readFileSync(new URL('../../dist/folds/quanta.js', import.meta.url), 'utf8'),
  readFileSync(new URL('../../dist/distribution/tokenize.js', import.meta.url), 'utf8'),
  readFileSync(new URL('./module.mjs', import.meta.url), 'utf8'),
])

/**
 * Return a structurally compatible Quality-SGD v2 AssertionModule.
 * `terms` contains individual token forms considered unfamiliar to the audience.
 * No Quality-SGD dependency, model call, browser capture, or rewrite is performed.
 */
export function isoglossModule(supplied, suppliedCost = { evaluations: 1 }) {
  requireThat(supplied !== null && typeof supplied === 'object', 'Isogloss configuration required')
  requireThat(Array.isArray(supplied.terms) && supplied.terms.every((term) =>
    typeof term === 'string' && /^[a-z](?:[a-z''-]*[a-z])?$/i.test(term)),
  'Audience terms must be individual nonempty token forms supported by Isogloss')
  requireThat(Number.isInteger(supplied.cap) && supplied.cap >= 0 &&
    Number.isInteger(supplied.foldWords) && supplied.foldWords > 0,
  'Fold cap must be a nonnegative integer and foldWords a positive integer')
  requireThat(suppliedCost !== null && typeof suppliedCost === 'object' && !Array.isArray(suppliedCost) &&
    Object.entries(suppliedCost).every(([unit, amount]) => unit.trim().length > 0 &&
      Number.isFinite(amount) && amount >= 0), 'Costs require named, finite, nonnegative amounts')

  // Canonical copies prevent caller mutations or lexicon order from changing an
  // already-versioned evaluator. Cost declarations are part of that identity.
  const options = {
    terms: [...new Set(supplied.terms.map((term) => term.toLowerCase()))].sort(),
    cap: supplied.cap,
    foldWords: supplied.foldWords,
  }
  const cost = Object.fromEntries(Object.entries(suppliedCost).sort(([a], [b]) => a.localeCompare(b)))
  const version = `1:${packageVersion}:${implementationDigest}:${digest({ options, cost })}`
  const claim = 'The configured Isogloss plain-text fold report contains no over-cap folds.'
  const card = {
    id: 'isogloss.text-folds',
    version,
    title: 'Isogloss text-fold diagnostic',
    path: ['communication', 'legibility'],
    claim,
    evidenceKind: 'deterministic',
    input: {
      schemas: ['quality-sgd.text/v1'],
      capabilities: ['audience-lexicon'],
      description: 'Artifact data.text string and a configured audience lexicon of unfamiliar token forms, fold word count, and cap.',
    },
    assumptions: [
      'The supplied text covers the declared artifact scope and the host binds it to the current artifact and environment digests.',
      'The configured token forms and cap are appropriate for the intended audience; the adapter does not establish this empirically.',
    ],
    guarantees: [claim],
    doesNotGuarantee: [
      'Word folds and lexical novelty are proxies, not measured browser folds or reader-comprehension guarantees.',
      'No semantic fidelity, numerical correctness, complete concept inventory, or rendered geometry guarantee.',
      'Diagram compression credit is not enabled. Familiar tokens still require attention; zero counted novelty is not zero cognitive cost.',
    ],
    requires: [],
    costUpperBound: { ...cost },
    calibration: {
      status: 'not-applicable',
      evidence: [],
      scope: 'Deterministic predicate over a configured text-counting report; audience fit and the cognitive validity of its caps remain unqualified.',
    },
  }

  return {
    id: 'isogloss', version, includes: [],
    assertions: [{
      card,
      async evaluate(context) {
        context.signal?.throwIfAborted()
        const data = context.artifact.data
        requireThat(data !== null && typeof data === 'object' && typeof data.text === 'string',
          'Isogloss requires artifact.data.text')
        const report = foldReport(data.text, new Set(options.terms), {
          cap: options.cap, foldWords: options.foldWords,
        })
        requireThat(report.length > 0, 'No text folds were measured')
        report.forEach((fold, index) => requireThat(fold.index === index &&
          Number.isInteger(fold.quanta) && fold.quanta >= 0 && fold.cap === options.cap &&
          fold.overloaded === (fold.quanta > fold.cap), 'Invalid Isogloss fold report'))
        const evidence = `isogloss:${version}:${digest({ text: data.text, report })}`
        const failures = report.filter((fold) => fold.overloaded)
        return {
          status: failures.length > 0 ? 'fail' : 'pass',
          findings: failures.map((fold) => ({
            address: `text/fold/${fold.index}`,
            message: `${fold.quanta} counted text quanta exceeds ${fold.cap} (characters ${fold.start}-${fold.end})`,
            evidence: [evidence],
          })),
          evidence: [evidence],
          loss: { lower: failures.length, upper: failures.length, unit: 'overloaded-text-folds' },
          actualCost: { ...cost },
        }
      },
    }],
  }
}
