# Blinded reader alignment study

This tool measures first-exposure task performance, preserves source and numeric commitments as explicit questions, and collects preference separately. It is intended for **business decision-makers unfamiliar with technical jargon**. A lower Isogloss count is a diagnostic; the reader study supplies a way to investigate whether a communication change helps the intended audience. The staged HTTP player keeps source and other versions outside the browser until the preceding responses have been recorded.

**Current evidence status:** the tooling is implemented and tested; no real reader ballots have been collected by this implementation. The example uses four exact, already-public historical rewrites and is exploratory. Its source-answer labels were drafted by a model and have not received independent human review. Running tests, preparing packets, or replaying a model does not complete audience calibration or establish the utility of a composed gate.

## Prepare a real study

Build first. The public study API is Node-only and can be imported as `isogloss/study`; it does not import Quality-SGD or call a model.

```sh
npm ci
npm run build
mkdir -p .study-runs
node tools/studies/prepare-reader-example.mjs .study-runs/pilot-spec.json
node tools/studies/reader.mjs register .study-runs/pilot-spec.json .study-runs/pilot
```

`register` creates a new directory exclusively; it never overwrites a prior registration. Every run directory contains a `.gitignore` excluding its contents. Directories use local mode `0700`, files `0600`. These are local safeguards, not a hosted security model.

| Output | Who receives it |
| --- | --- |
| `public/registration-commitment.json` | The operator records its digest before collection; it can be published without exposing answers or condition assignments. |
| `public/<packet-id>.html` | Standalone exploratory fallback only; do not give it to staged-server readers. |
| `public/<packet-id>.json` | Full fallback packet for the terminal client and operator-side server storage; do not serve it directly. |
| `private/registration.json` and `private/*.key.json` | Operator only. They include the full conditions, identity, source-answer labels, and randomized assignments. |
| `responses/` | Operator only. Returned records include pseudonyms and background; they are not public research artifacts. |
| `analyses/` | Operator only. Full assessments include participant rows. |

## Staged HTTP player

Use this player when source material and the other arm must remain outside the reader's context during first exposure:

```sh
node tools/studies/serve-reader.mjs .study-runs/pilot
```

The command serves loopback and prints one opaque URL per registered participant. Open a distinct URL for each eligible reader on the operator's computer. It does not deploy a service or contact participants. The programmatic `startReaderStudyServer` API is exported from `isogloss/study/server` for a caller-managed host. This implementation's supported deployment is one trusted operator process and one writer for the run directory; an authenticated remote service needs an appropriate deployment around it.

The browser's initial HTML is a static shell with no passages, assignments or answer keys. Its phase-scoped API sends only:

| Recorded phase | Material returned to the browser |
| --- | --- |
| Before enrollment | Audience and eligibility questions. |
| First exposure | One assigned text and its task questions. Other text, full source and reference answers remain server-side. |
| After **all** first-exposure answers are recorded | A/B texts for the current preference question; no full source. |
| After that preference is recorded | Full source and the explicit commitment questions for that comparison. Correct answers and reference fidelity labels remain server-side. |
| After all phases complete | The participant's own response download. The operator's final response file is also written automatically. |

The server validates types, exact task IDs/units, phase and revision; it serializes competing requests and rejects stale replay or attempts to skip phases. It awaits an atomic, fsynced state write before returning later material. Refresh or an orderly server restart resumes the recorded phase. No private directory or full-packet static routes are served. A run-directory writer lock prevents a second server from sharing state; after a crash, verify the old process is stopped before removing its stale lock. Corrupt state fails closed.

The participant URL is a bearer capability, not authenticated identity. The server cannot prove who supplied an answer, whether they consulted outside material, or whether the operator previously revealed a packet. Do not distribute the fallback HTML/JSON to readers using the staged protocol. Recorded time spans phase delivery to submission and can include idle or disconnected time; it is not proof of active reading. Keys, full packets, event history and participant background remain operator-side and private by default.

The same prepared historical cases can be served through this player, but transport enforcement does not make those already-inspected cases fresh, independently labeled, or representative. The checked-in pilot commitment remains explicitly exploratory. A confirmatory study of a current rendered composition must freeze its actual host/evaluator/composition identity, display conditions, source-label review and sampling design before collection.

## Standalone exploratory fallback

The standalone HTML and terminal client are convenient local fallbacks; they do **not** enforce the stronger outside-context boundary because their packet contains both texts and the source for later display. Do not use their mechanics tests as evidence that the staged boundary was met.

Give each fallback reader **one** HTML file. They enter a pseudonym, background and eligibility attestations; answer every first-exposure task; download a checkpoint; compare both versions without the source; then assess explicit commitments against the source. They download the final JSON and return it to the operator, who puts it in `responses/`. Do not combine readers on one packet or let the same reader replay alternate assignments.

A terminal client follows the same phases and writes the first-exposure checkpoint before revealing another version:

```sh
node tools/studies/reader.mjs play \
  .study-runs/pilot/public/REPLACE-PACKET-ID.json \
  .study-runs/pilot/responses/reader-01.json
```

The fallback HTML contains only the public packet; it never embeds the answer key. A participant can nevertheless inspect source or files early. Blinding depends on following the protocol. Its UI enforces display order during ordinary use; it does not provide adversarial prevention or authentication. Recognizable style, existing public artifacts, metadata in source text, and later A/B carryover can reveal identity or affect judgments in either player.

## Assess returned evidence

Save the operator's actual evidence-use attestations in `.study-runs/use.json`:

```json
{
  "priorAnalyses": 0,
  "adaptedUsingTheseCases": true,
  "independentParticipants": true,
  "registrationRecordedBeforeCollection": true,
  "labelsReviewedBeforeCollection": false
}
```

Those values describe the shipped historical pilot: cases have been inspected and source labels are unreviewed. Change an attestation only when the underlying fact is true. Rehashing a new protocol or removing a result file does not erase prior exposure or analysis.

```sh
node tools/studies/reader.mjs assess .study-runs/pilot .study-runs/use.json
```

The command validates every packet/key/response binding, unique participant and packet IDs, exact task types and numeric units, first-exposure assignment, unknown/duplicate answers, evidence scope and fixed sample count. Numeric tolerances belong to the registered task, never the response. Altered text, identities or questions fail integrity checks; missing data remain incomplete. No unit conversion, relabeling, or exclusion is silently inferred from a reader's answer.

The command writes a new assessment record and treats existing analysis records as prior looks. This prevents accidental repeated first-look claims in the same directory. It cannot detect deleted files, hidden earlier analyses, fabricated provenance or replay under a new pseudonym.

The console contains aggregate output; the full file additionally contains participant rows and background. Keep raw responses and full assessments private. Public release of even deidentified participant records requires explicit consent and a disclosure review appropriate to the material. This tool does not upload, publish, or contact anyone.

## What the analysis means

Each participant sees baseline first for half the cases and candidate first for half, with cryptographically randomized allocation and order. **Only first exposure contributes to comprehension.** Every task is scored against its registered source answer; unanswered and `cannot-judge` items receive zero credit and remain counted as missing/abstaining evidence. Cases receive equal weight within each condition, followed by equal participant weight.

Later preference is the participant's mean of candidate win `+1`, tie `0`, and baseline win `−1`; `cannot-judge` is separate incomplete evidence. It is not a probability of factual correctness. Source-visible fidelity asks whether each explicit commitment is preserved by A and B. The report separates observed fidelity-failure judgments from agreement with the operator's reference labels; neither can make a disputed reference label true.

The record also reports elapsed time, self-reported effort, declared generation/collection cost vectors, and a descriptive decision utility. Within each arm the utility is:

```text
− (1 − mean task accuracy) × cost per incorrect answer
− mean reported fidelity-failure rate × cost per fidelity failure
− mean first-exposure seconds × cost per reader second
```

These are registered decision weights in the supplied unit, not measured financial consequences. Generation cost vectors are retained separately and never added to incompatible utility or time units. An empty generation cost vector means **unreported**, not free. The historical tournament records arm-level token totals but cannot allocate them reliably to the four selected passages, so this example leaves per-study generation costs unreported.

For a complete, fresh, fixed confirmatory study with independent participant clusters and prereviewed non-model reference labels, the implementation can compute three simultaneous one-sided Hoeffding bounds: a lower bound on mean comprehension gain, a lower bound on mean preference gain, and an upper bound on candidate fidelity-failure judgments. Alpha is divided by three. Comprehension/preference summaries have range `[-1,1]`; fidelity-failure summaries have range `[0,1]`. With `n` participants, the half-widths are respectively `2 × sqrt(log(3/alpha)/(2n))` and `sqrt(log(3/alpha)/(2n))`, clipped to their possible range.

This conservative calculation does not count repeated cases as independent people. It covers the frozen case set under the declared reader sampling and independence assumptions. It supplies no transfer guarantee to new domains, unfamiliar terms or different readers. A convenience sample does not represent every business decision-maker. There are no inferential bounds on the displayed utility, cost, effort or time comparisons. More efficient designs or repeated/adaptive studies need their own justified analysis.

| Status | Meaning |
| --- | --- |
| `insufficient-evidence` | A planned reader, answer or judgment is missing/abstaining, or an included record is ineligible. |
| `exploratory-only` | Complete evidence, but exploratory registration, reuse/adaptation, unreviewed labels or unestablished independence prevents confirmation. |
| `meets-registered-criteria` | All three registered bounds meet their thresholds under the stated assumptions. |
| `does-not-meet-registered-criteria` | Eligible complete evidence does not establish every threshold; it does not prove no benefit exists. |

Test/model actors are explicitly distinguishable and never counted as human participants. Provenance and participant identity are attestations. Integrity digests do not establish trusted code execution, informed consent, honest recruitment, a trusted timestamp or correct labels.

## Identity and composition

The protocol records a versioned implementation/configuration/scope identity for each condition. For a current host-backed study, the optional `identity.qualitySgd` object records `hostVersion`, `assertionProtocol: "quality-sgd.assertion/v1"`, the exact `evaluatorDigests` from the selected assertions, and `compositionDigest` from the compiled gate. Copy the actual host values into the frozen protocol; changes require a new registration and explicit qualification review. Missing this optional object remains missing when an old registration is loaded, so historical registrations are not silently rebound. The study API remains independent of a particular host release. It does not automatically promote an assertion card to qualified.

The example identifies **historical output records**, including producer labels and exact output bytes. The archived experiment does not recover the full original implementation/configuration identity. Its hashes must not be described as qualification of the current Isogloss adapter or a newly composed gate.

The next composed-gate study should freeze a baseline and a specified composition—such as lexical fold diagnostic plus source commitments and exact numeric preservation—then sample distinct cases before evaluating. Record each facet's verdict, missingness and cost, the composition's acceptance rule, actual accepted/rejected outputs, and the same reader outcomes. Compare the whole decision rule, preserve correlated errors and rejected improvements, and measure whether added checks improve task outcomes enough to justify burden. A lower quanta count or multiplying component pass rates cannot establish that claim.

## Existing evidence audit

[historical-evidence.json](./historical-evidence.json) audits actual archived outputs and exercises Quality-SGD's public known-label calibration API with `mode: exploratory`, prior use, adaptation and dependence explicitly declared. Reproduce it using an installed host's public entry:

```sh
node tools/studies/review-historical.mjs \
  /path/to/installed/quality-gate-sgd/dist/index.js \
  .study-runs/historical-audit.json
```

The v3 corpus contains 60 cases clustered within 10 passages. Against its frozen model-authored labels, the historical source-direct judge accepted 1 of 30 drift cases and rejected 9 of 30 faithful cases. Its original unlock criterion was not met (`kappa = 0.667`; archived label-stratified interval `[0.50, 0.83]`). The repository records contested labels; this audit does not quietly relabel those cases. Independent-case error bounds are not promoted because label validity and within-passage dependence are unresolved.

The tournament is a model judging rewrites while role-playing the audience. It supplies zero human task-answer or preference ballots. Those model judgments, the lexical counter and a runnable reader UI remain distinct forms of evidence.

## Implementation validation

```sh
npm run build
npm run typecheck
npm test
```

The implementation has 17 protocol tests covering packet secrecy, semantic-identity changes, finite-JSON identity, optional host identity, source snapshots, tampering, numeric units, duplicate/replayed ballots, missingness, model actors, evidence reuse, participant clustering and simultaneous bounds. Six additional real-HTTP tests verify phase-scoped disclosure, persistence before reveal, replay/concurrent submission rejection, private routes, restart, corruption handling and suppression of private parser diagnostics. The complete repository suite passes 140 tests.

A local Playwright run completed all four tasks and later phases through the real staged server, inspected 14 HTTP response bodies for source/other-arm/reference-label leakage, verified final download, and checked desktop/mobile rendering. Its response was explicitly marked `test`; assessment counted zero eligible human readers. Standalone fallback mechanics were checked separately. None of these checks establishes reader comprehension or verifier validity.
