# Staged rendered reader comparison

This study prepares a comparison of **two current interactive layouts of one invented business case** for business decision-makers unfamiliar with technical jargon. It uses the baseline and improved fixtures from [Quality-SGD](https://github.com/andrew-templeton/quality-gate-sgd/tree/codex/quality-sgd-v2/examples/v2/rendered), with the same source quantities, all-in cost, pilot condition, downside, forecast uncertainty and next action.

**Evidence status:** 12 planned readers, six first assigned each layout, **zero real ballots**. Task answers and fidelity labels are model-authored and unreviewed. The study is exploratory. Browser tests establish delivery, geometry and control behavior; they do not establish comprehension, preference superiority, understood relationships per fold, audience calibration, or composition validity.

The contrast bundles spacing, density and progressive disclosure. It cannot estimate individual facet effects or general-population utility. The underlying [communication conjunction](https://github.com/andrew-templeton/quality-gate-sgd/blob/codex/quality-sgd-v2/docs/v2/COMMUNICATION.md) binds source annotations and rendered evidence; its deterministic pass is not reader evidence. The source annotations are authored fixture annotations, not independently qualified semantic extraction.

## Prepare and serve

```sh
npm run build
mkdir -p .study-runs
node tools/studies/prepare-rendered-example.mjs \
  /path/to/quality-sgd/examples/v2/rendered/fixture.mjs \
  .study-runs/rendered-spec.json \
  studies/rendered-reader/host-identities.example.json
node tools/studies/reader.mjs register \
  .study-runs/rendered-spec.json .study-runs/rendered-pilot
node tools/studies/serve-reader.mjs .study-runs/rendered-pilot
```

Use new specification and run paths. The optional identity file binds the exact host evaluator and composition hashes; the supplied example records Quality-SGD `2.0.0-dev.3`, core revision `5b97e70323ec299bb80ff201368c9eee48ffbe86`. Its communication contract digest is `9223662ecf38e5c5fc32e7bd5420c616078717792a2cfeffe9e003a49f72bd76`. When that composition changes, supply the new identities and prepare a fresh registration. Do not silently attach new claims to an old pilot. Omitting the file creates an explicitly presentation-only study.

This experimental branch retains package version `0.6.0-dev.0`: that version participates in the assertion adapter identity already bound by the current core composition. Pin the source commit for this study extension. The browser record separately hashes the exact server, study runtime, player, bridge and audit files; an older installed artifact with the same development version does not contain these additions.

The preparation tool imports the operator-selected **trusted fixture module**, calls its baseline and improved renderers once each, and adds static presentation instrumentation. It does not import the Quality-SGD runtime into Isogloss or add its assertion modules to this core. Full final HTML bytes, template implementation identity, source, audience, task questions and optional composition identity are bound in the registration. The specification includes a separate explicit allowlist of trusted final HTML digests.

The server prints opaque session URLs. Give a different URL to each reader. It serves loopback by default; no deployment or third-party contact occurs. The fixed allocation randomly shuffles six baseline-first and six candidate-first sessions before collection. Keep assignment keys on the operator side.

The new mode is `assignment: "between-participant-single-case"`. A reader answers this business case once on first exposure, then compares both presentations, then checks the source. Repeating the same source as another first-exposure case would teach its answers and contaminate the comparison. Existing text-only protocols retain their even-case within-participant design and their original identities; the historical pilot remains separate.

## What reaches the reader

1. The static player shell and eligibility screen contain no case text, alternatives, source or expected answers.
2. First exposure authorizes only the assigned presentation URL and its task questions. Direct requests for the other side fail. The server must persist the first answers before either alternative becomes available.
3. Preference authorizes both presentations. The reader must record an opening of each before preference can be saved.
4. Only after preference is persisted does the source appear. Correct task answers, source rationales, reference fidelity labels and baseline/candidate condition labels remain on the server.

The player displays the presentation in a separate full-width view, with a **44 CSS-pixel return toolbar outside the iframe**. Forms and source checks stay outside it. Inside the iframe, the original header, scrolling, disclosure and request-review button retain their behavior. The example button only changes local display text; it sends no review request.

The iframe has an opaque origin (`sandbox="allow-scripts"`, without same-origin, forms, popups or parent-navigation permission). Response CSP permits only the trusted inline script hashes and inline style, with no network connections, nested frames, form submissions or base-URL changes. The parent permits frames only from its own server. This is an explicit trust boundary around **known, reviewed templates**, not a general HTML sanitizer or approval of arbitrary scripts. The current fixtures have no free navigation. Operator-supplied templates require their own behavioral review before their hashes enter the allowlist.

The legacy `public/` folder name is operator storage: its complete JSON packets contain both presentations and source. Do not serve those files or give them to staged readers. Rendered studies do not generate a standalone fallback HTML and cannot be played through the text terminal. Public fixture code and recognizable styles can still reveal conditions to a motivated reader; exclude prior exposure and ask readers not to inspect source code or look up answers. Server phase separation does not authenticate honest reader behavior.

## Viewport and interaction evidence

Every completed presentation opening records its HTML digest, side, phase, inner CSS viewport, device-pixel ratio, outer viewport, toolbar size, user-agent string, opening/closing times, and up to 500 load/resize/scroll/control events. A response for a rendered first exposure must include its assigned opening; a rendered preference must include both openings. Unknown surfaces, changed digests, wrong-side first openings, duplicate opening IDs and malformed times are rejected. These are browser/client assertions, not authenticated proof of attention or understanding.

To match the original full-page **content viewport**:

| Original content view | Required outer player viewport | Recorded iframe viewport |
| --- | --- | --- |
| Desktop | 1100 × 804 CSS px | 1100 × 760 CSS px |
| Narrow | 390 × 888 CSS px | 390 × 844 CSS px |

An outer browser height of 760 pixels gives a 716-pixel iframe, not the original 760-pixel view. Keep that difference in the evidence. Other browser sizes remain observable exploratory conditions; their results do not establish behavior at an unobserved target size. Resizing and scrolling are retained in each opening's event record.

The underlying fixture's provisional budgets are seven total decision elements in the closed entry view, nine in the open support view, and two novel concepts. These are declared design caps, not human capacity constants. The current study does not invent a higher cap or turn a lower count into proof of comprehension.

The [browser validation](./browser-validation.json) checks eight conditions: baseline/improved × desktop/narrow × closed/open disclosure. For those exact bytes, browser and viewports, all eight element-geometry comparisons matched and seven iframe/standalone PNG pairs matched byte for byte. The narrow baseline/open capture differed within the disclosure control while its geometry and font metrics matched; pixel equivalence across all eight captures is therefore unestablished. Keyboard and touch disclosure/action controls worked. No off-server requests occurred. Other dimensions, browsers, deep-link entry states and arbitrary scroll positions were not established by these eight screenshot comparisons. The [player screenshots](./desktop-player.png) and [narrow view](./narrow-player.png) show the toolbar outside the measured surface.

Reproduce the browser audit using an installed Playwright and Chromium:

```sh
node tools/studies/check-rendered-reader.mjs \
  .study-runs/rendered-pilot \
  /path/to/quality-sgd/examples/v2/rendered/fixture.mjs \
  /path/to/playwright/index.mjs \
  /path/to/chromium \
  /tmp/new-rendered-reader-check
```

The audit copies two unused packets into a separate test run, marks both actors `test`, records `cannot-judge` task answers and neutral test preferences, and checks that the original prepared pilot still has no responses. It does not manufacture human evidence. Source/key knowledge used by test automation is outside the tested browser payload; this test is not a simulated reader judgment.

## Interpretation, costs and privacy

Between-participant comprehension is the difference of the observed group means on this one fixed case. No within-participant difference is invented for a reader who saw only one first version. The exploratory single-case mode receives **no paired confidence bounds**. Missing/ineligible responses or an incomplete six-per-arm allocation remain insufficient evidence. Preference and source-visible fidelity are later observations with carryover limitations and are reported separately from first-exposure task recovery.

The tasks recover net benefit, all-in annual cost, store population, pilot duration, downside loss, material pilot condition, forecast uncertainty and next action. They do not establish whether the underlying business forecast is true. Source-visible fidelity judgments are reader observations against unreviewed proposed reference labels, not qualified semantic judgments. The criteria and decision-point costs are provisional operator assumptions; no general business utility is measured by this preparation.

Preparation records one actual fixture renderer invocation per arm. Server phase durations include time spent on tasks, presentations, idle activity and interruptions. View openings are not verified active reading time. Editing cost, model tokens, currency, energy and machine ownership cost remain unmeasured.

Run directories are ignored and private by default. Keys, raw responses, pseudonymous IDs/backgrounds, detailed view records and full analyses remain with the operator. The assessment console omits participant rows and per-opening condition records. Public release of participant records requires explicit consent and appropriate deidentification; this tool neither publishes records nor contacts anyone. The checked-in artifacts contain only the protocol commitment, public fixture/host identities and clearly identified automated geometry/protocol evidence.

The [registration commitment](./registration-commitment.json) binds the current prepared pilot. Its exact source digest is `dd611101fdeb4d9c07aca96ea4e5deea6b4338e295932cdfeee3d1ad352baecc`, matching the current public communication source inventory. Geometry/evidence preparation is complete for the checked conditions; understood relationships per fold, audience comprehension and composition utility still await actual eligible-reader responses and appropriate reference review.
