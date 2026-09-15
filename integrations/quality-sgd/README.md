# Isogloss as an external Quality-SGD module

This integration contributes one audience-legibility diagnostic to a larger quality gate. It lives and is versioned with Isogloss; [Quality-SGD](https://github.com/andrew-templeton/quality-gate-sgd) owns composition, budgets, calibration, and candidate admission. The adapter imports the real Isogloss `foldReport` and has no runtime dependency on Quality-SGD.

The target host contract is the development [Quality-SGD v2 proposal](https://github.com/andrew-templeton/quality-gate-sgd/pull/2). This checkout example is not an installed package export. Build Isogloss before importing it:

```sh
npm ci
npm run build
```

From an application with the v2 host available, import the adapter from your pinned Isogloss checkout:

```js
import { v2 } from 'quality-gate-sgd';
import { isoglossModule } from './vendor/isogloss/integrations/quality-sgd/module.mjs';

const language = isoglossModule({
  terms: ['quadrature', 'posterior'], // unfamiliar token forms for this audience
  cap: 4,                         // an operator-selected diagnostic cap
  foldWords: 180,                  // paragraph-aligned text approximation
});

const gate = v2.compileGate([language], ['isogloss'], {
  required: ['isogloss.text-folds'],
  advisory: [],
});

const text = 'The posterior uses quadrature across 12 scenarios.';
const result = await v2.evaluateGate(gate, {
  artifact: { id: 'proposal', digest: v2.digest({ text }), data: { text } },
  environmentDigest: v2.digest({ audience: 'reviewer-v1', scope: 'proposal-text' }),
}, new v2.BudgetLedger({ evaluations: 1 }));

console.log(result.status);
console.log(v2.modelCard(gate));
```

The supplied artifact digest must cover actual content and relevant dependencies. Include audience, source commitments, policy inputs, and other environment settings when computing the environment digest in a real application.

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
| Identity | Package version, adapter code, built folding/tokenization code, canonical configuration, and declared cost |
| Evidence | Digest binding the evaluator version, full input text, and fold report |

The current folding implementation depends on `dist/folds/quanta.js` and `dist/distribution/tokenize.js`; both files are included in the implementation fingerprint. Extend that list if its dependency closure changes. Rebuild and start a fresh process after changing the implementation. Configuration and cost inputs are copied when constructing a module; later caller mutations do not change that evaluator. Digest identity supports freshness checks, not independent authentication of a trusted local module.

`terms` accepts individual token forms supported by the current English-oriented tokenizer, not multiword phrases or an automatically inferred audience model. Numeric figures count toward the cap even when no terms are configured. Paragraphs are not split, so `foldWords` is an approximation rather than a strict maximum. Empty or malformed text is rejected; the host reports a thrown evaluator error as unavailable, not pass.

The adapter does not measure rendered folds, verify comprehension, preserve source meaning, or establish the cognitive validity of a cap. It gives no diagram compression credit and does not treat familiarity as proof that material consumes no reader attention. Its deterministic card's `not-applicable` calibration status applies to the counting predicate only. Isogloss's separate rewriting and model-judge calibration results do not qualify this diagnostic as a semantic judge.

An optional second argument supplies fixed cost units, for example `{ evaluations: 1, analysis_units: 2 }`; budget those units in the host. They are declared accounting units, not measured tokens, elapsed time, or currency. This adapter emits findings; it does not launch a remediation harness or modify the artifact.

## Verification

```sh
npm run build
npx vitest run test/quality-sgd.test.ts
npm run typecheck
```

The focused tests execute the built Isogloss counter, exercise passing and failing evidence, reject missing text and invalid configuration, and verify stable configuration snapshots. They do not install or invoke the optional Quality-SGD host.
