> Development integration release: `isogloss@0.6.0-dev.0`. Public source is on this branch; no new npm registry release is implied.

# Isogloss as an external Quality-SGD module

This integration contributes one audience-legibility diagnostic to a larger quality gate. It lives and is versioned with Isogloss; [Quality-SGD](https://github.com/andrew-templeton/quality-gate-sgd) owns composition, budgets, calibration, and candidate admission. The adapter imports the real Isogloss `foldReport` and has no runtime dependency on Quality-SGD.

The target host contract is `quality-sgd.assertion/v1` in the development [Quality-SGD v2 proposal](https://github.com/andrew-templeton/quality-gate-sgd/pull/2). The adapter is an installed package export with TypeScript declarations. Build Isogloss before importing a checkout or packing it:

```sh
npm ci
npm run build
```

From an application with independently installed Isogloss and the v2 host:

```js
import { v2 } from 'quality-gate-sgd';
import { isoglossModule } from 'isogloss/quality-sgd';

const language = isoglossModule({
  terms: ['quadrature', 'posterior'], // unfamiliar token forms for this audience
  cap: 4,                         // an operator-selected diagnostic cap
  foldWords: 180,                  // paragraph-aligned text approximation
  audienceId: 'business-reader-v1',
  scope: 'decision-summary',
});

const gate = v2.compileGate([language], ['isogloss'], {
  required: ['isogloss.text-folds'],
  advisory: [],
});

const text = 'The posterior uses quadrature across 12 scenarios.';
const result = await v2.evaluateGate(gate, {
  artifact: { id: 'proposal', digest: v2.digest({ text }), data: { text } },
  environmentDigest: v2.digest({ audience: 'business-reader-v1', scope: 'decision-summary' }),
  available: {
    schemas: ['quality-sgd.text@1'],
    capabilities: ['audience-lexicon'],
  },
}, new v2.BudgetLedger({ evaluations: 1 }));

console.log(result.status);
console.log(v2.modelCard(gate));
```

The supplied artifact digest must cover actual content and relevant dependencies. Include audience, source commitments, policy inputs, and other environment settings when computing the environment digest in a real application. `available` is mandatory for execution: the exact key is schema ID `quality-sgd.text` plus schema version `1`, joined as `quality-sgd.text@1`. Declaring an old `quality-sgd.text/v1` label or another version does not satisfy this contract.

## Composition within a larger objective

For a “communicate this decision to this reader” gate, supply independently implemented fidelity, numerical correctness, rendered geometry, and comprehension modules as appropriate. A parent module can include their IDs alongside Isogloss:

```js
// fidelity, arithmetic, and geometry are caller-provided AssertionModule objects.
const communication = {
  id: 'communication', version: '1',
  includes: ['isogloss', fidelity.id, arithmetic.id, geometry.id],
  assertions: [],
};

const gate = v2.compileGate(
  [language, fidelity, arithmetic, geometry, communication],
  ['communication'],
  {
    required: ['source.fidelity', 'numbers.consistent', 'render.geometry'],
    advisory: ['isogloss.text-folds'],
  },
);
```

The example IDs must exist in the supplied modules. Keeping the text diagnostic advisory is a reasonable starting point until its audience fit is established. It can be required when passing that exact counting policy is itself a requirement. A composed pass is the conjunction of the required predicates and their prerequisites; this lexical proxy does not establish the other guarantees.

## Assertion card and accounting

| Field | Meaning |
| --- | --- |
| Assertion | `isogloss.text-folds`, under `communication / legibility` |
| Input | `artifact.data.text`, plus configured unfamiliar token forms, `cap`, and `foldWords` |
| Predicate | Every measured plain-text fold has a count at or below the configured cap |
| Measurement | First occurrences of configured tokens across the document, plus distinct numeric figures per fold, using the existing Isogloss counter |
| Loss | Exact number of overloaded text folds; an integer count, not a confidence interval |
| Cost | One `evaluations` unit by default; no model or network calls |
| Identity | Standard descriptor binding protocol, package/build fingerprint, immutable configuration/cost, applicability, statement and executable input schema |
| Evidence | Digest binding the full evaluator identity, input text and fold report |

The current folding implementation depends on `dist/folds/quanta.js` and `dist/distribution/tokenize.js`; both files and the adapter are included in the implementation fingerprint. Extend that list if its dependency closure changes. Rebuild and start a fresh process after changing the implementation. Configuration and cost inputs are copied and frozen when constructing a module; execution reads that same immutable configuration. Changing the terms, cap, fold size, cost, audience or scope changes `assertion.contract.evaluatorDigest`, independently of a card's display version. Old qualification cannot be transferred by preserving a version label. Digest identity supports freshness checks, not independent authentication of trusted local code or undocumented mutable external state.

The portable input descriptor binds the own `artifact.data.text` property to an executable string schema with minimum length one. Other payload fields may belong to sibling modules. The host checks schema/capability declarations and validates this value before dispatching or spending on the assertion; malformed, missing and version-incompatible input becomes unavailable. A whitespace-only string passes shape validation but still has no measurable fold; the evaluator rejects it as unavailable. Shape validation does not establish document scope, audience fit, source fidelity or completeness.

`terms` accepts individual token forms supported by the current English-oriented tokenizer, not multiword phrases or an automatically inferred audience model. Numeric figures count toward the cap even when no terms are configured. Paragraphs are not split, so `foldWords` is an approximation rather than a strict maximum. `audienceId` and `scope` are explicit applicability metadata with defaults `operator-configured-audience` and `supplied-artifact-text`; name them more precisely for a real study. Empty or malformed text is rejected; the host reports a thrown evaluator error as unavailable, not pass.

The adapter does not measure rendered folds, verify comprehension, preserve source meaning, or establish the cognitive validity of a cap. It gives no diagram compression credit and does not treat familiarity as proof that material consumes no reader attention. Its deterministic card's `not-applicable` calibration status applies to the counting predicate only. Isogloss's separate rewriting and model-judge calibration results do not qualify this diagnostic as a semantic judge.

The [reader study tooling](../../studies/reader-alignment/README.md) provides separate packet/key preparation, a blinded browser or terminal game, source and numeric task scoring, and validated evidence ingestion. It records explicit evaluator/configuration/scope identities and keeps first-exposure comprehension separate from later preference. This is a way to collect audience evidence; its unplayed historical pilot does not qualify this adapter or a composition.

An optional second argument supplies fixed cost units, for example `{ evaluations: 1, analysis_units: 2 }`; budget those units in the host. They are declared accounting units, not measured tokens, elapsed time, or currency. This adapter emits findings; it does not launch a remediation harness or modify the artifact.

## Verification

```sh
npm run build
npx vitest run test/quality-sgd.test.ts
npm run typecheck
# Explicit optional-host check against a separately installed public entry:
npm run test:quality-sgd -- /path/to/node_modules/quality-gate-sgd/dist/index.js
```

The focused tests execute the built Isogloss counter and validate frozen configuration/input behavior. The separate conformance command imports the installed `isogloss/quality-sgd` export and supplied host public entry, exercises actual pass/fail reports, zero-dispatch input failures, discovery compatibility, identity changes, stale qualification rejection and prerequisite blocking. `consumer-types.mts` is a TypeScript consumer fixture to compile with both packages installed. Neither package vendors the other's implementation; passing conformance makes no new reader or semantic-validity claim.
