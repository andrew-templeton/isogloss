# isogloss

**Audience-legibility engine.** An *isogloss* is the boundary line between two regions that differ in a linguistic feature. This library measures the distance between a document's linguistic distribution and a target audience's, plans the lowest-energy rewrite that closes it, and verifies - with blinded, cross-provider judges - that the intended takeaway survived the move.

For direct audience evidence, the [blinded reader study](./studies/reader-alignment/README.md) records first-exposure task answers, numeric commitments, source fidelity, preference and cost. Its staged player keeps other versions and source material on the server until earlier responses are recorded. Its historical pilot is ready for eligible readers; no human ballots have been collected by that implementation. Model-judge rankings and lexical counts do not establish human comprehension.

The [rendered reader comparison](./studies/rendered-reader/README.md) applies the staged protocol to current interactive business-case layouts, with exact presentation identities, recorded iframe viewports and a single first-exposure case per reader. Browser geometry/protocol checks are complete for the stated conditions; its exploratory 12-reader pilot has zero real ballots and no demonstrated comprehension or utility improvement.

```
npm install isogloss
```

For use within a larger assertion composition, see the [external Quality-SGD module example](./integrations/quality-sgd/README.md). It exposes a scoped text-fold diagnostic with an explicit assertion card; the composition engine remains a separate project.

The objective, stated once: **minimal semantic loss with maximal legibility between readers.** Every mechanism below is one of those two terms made measurable - semantic loss by fidelity judges and document-embedding distance, legibility by frequency math, collision detection, and working-memory budgets.

## The idea

A document written inside one linguistic community is illegible to another not because the ideas are too hard, but because its **distributions** are wrong for the reader:

1. **Lexical**: its words sit in the wrong region of the reader's Zipf curve. `distributional shift` is a frequent term among ML engineers and a near-zero-frequency term among private-equity partners - who *do* own the same concept under other words (`the customer mix changes`).
2. **Conceptual**: it assumes a prerequisite frontier the reader does not have.
3. **Rate**: it introduces new material faster than a reader's working-memory budget per screenful (roughly 4 novel chunks per fold). Familiar material is free; only novelty spends capacity.

So "make this readable for X" decomposes into measurable operations:

- **Measure**: score every term against an audience-relative frequency table (a composable monoid union of sub-corpora plus typed whitelist tiers); classify each flagged term as `plain` (ordinary English the audience just doesn't write), `jargon` (rare everywhere: a term of art), or `collision` (the dangerous class: the audience *confidently misreads* it - "falsified" read as *forged*, "holdout" read as *a party refusing to sign*. Frequency models cannot see collisions; they must be declared, swept by a persona model, or detected geometrically - see [the embeddings layer](#the-embeddings-layer)). Count novel quanta per fold.
- **Plan**: route each finding through a closed treatment menu - `substitute` (audience owns the concept under other words), `introduce-then-use` (a load-bearing coinage: `pre-agreed checkpoints ("gates")`), `hover-gloss` (zero marginal cost when the surface supports hover - but never for collision terms, since the reader who misreads confidently has no reason to hover), `inline-gloss`, `link-out`. The plan is the cheapest edit set that clears the constraints - hence *lowest-energy*.
- **Rephrase**: an LLM rewrite conditioned on the plan, with the audience's native vocabulary injected as the sanctioned replacement lexicon and a hard ban list (rewriting at scale otherwise re-introduces the stylistic signature of LLM prose). The producer sees the author's intended takeaway; the judges never do.
- **Verify** (two-sided, both required, never traded off against each other):
  - **Fidelity** - a blinded judge *plays the target reader*, retells the candidate in two sentences without seeing the source or the intent, and a separate adjudication compares the retell to the frozen intended takeaway. All judges must affirm (dissent = revise, the cheap error). Judges should come from a **different provider** than the producer: same-family judges share the producer's blind spots. Calibrated against 40 labeled drift/faithful rewrites, this retell design **failed its pre-registered gate** (best kappa 0.15) - the diagnosis and the measured rebuild are in [the calibration section](#can-the-gate-see-labeled-drift-calibration).
  - **Legibility** - deterministic: flagged-term and collision counts down, non-native token rate down, no overloaded folds.

## Worked example

Source (ML-engineer register):

> The decay of the classifier's performance is attributable to distributional shift in the observed inputs, and also in the reactions to outputs of the populace it communicates with.

`isogloss plan source.md --audience pe-partner` (deterministic, free):

```
[collision] "classifier's"    -> substitute   misread-as: someone who classifies documents
[collision] "distributional"  -> substitute   misread-as: distribution (logistics or investor payouts)
[jargon]    "populace"        -> substitute
```

`isogloss shift` (producer: Anthropic; blinded judge: OpenAI - see [examples/classifier-decay](./examples/classifier-decay)):

> The model's accuracy degrades over time because the inputs it sees keep shifting: the customer mix changes, and so do the ways customers react to what it produces. Budget accordingly, because this is not a one-time purchase; it needs periodic re-tuning.

Fidelity: PASS (judge retell carries the takeaway). Legibility: collisions 2 -> 0, non-native rate 10.7% -> 7.3%.

Note what the shift did **not** do: it did not simplify the claim, hedge it, or gloss `distributional shift` with a definition. It substituted toward concepts the audience already owns and surfaced the implication the takeaway required (`not a one-time purchase`). That is a distribution shift, not a dumbing-down.

## Three modes

Is the machinery worth it, or would one good prompt do? The library ships its own null hypotheses as first-class modes so the question is testable instead of rhetorical:

![Three modes](./assets/modes.svg)

| mode | audience context | measurement | fidelity gate | API calls |
|---|---|---|---|---|
| `direct: basic` | one line ("for a private-equity partner") | none | none | 1 |
| `direct: advanced` | the full audience JSON, in-context | none | none | 1 |
| `isogloss` | full audience model, compiled into a plan | Zipf + collisions + folds | blinded, cross-provider, revise-on-dissent | 2-4 |

All three modes receive the same frozen **intended takeaway** - the comparison isolates the value of measurement and gating, not access to information. `direct: advanced` is the interesting control: it sees *everything* isogloss sees, in one context window, one forward pass. If it matched the full pipeline, the pipeline would be ceremony.

Run any mode from the CLI:

```bash
npx isogloss direct doc.md --audience pe-partner --mode basic --takeaway "..."
npx isogloss direct doc.md --audience pe-partner --mode advanced --takeaway "..."
npx isogloss shift  doc.md --audience pe-partner --takeaway "..."
```

The tournament below measures which mode wins, on which dimension, at what token cost.

## Which mode wins, at what cost

Blind pairwise tournament over 10 passages (ML / infra / quant registers, PE-partner and general-exec audiences), every method pair judged in **both orders** (position bias cancels) on **two dimensions that are never averaged together**, Bradley-Terry abilities fitted per dimension with bootstrap intervals. Same producer model for all three methods; judge from a different provider; all methods given the same frozen takeaway. Provenance run: producer `anthropic:claude-opus-4-8`, judge `openai:gpt-5.6-sol`, 2026-08. Full data in [`bench/results/tournament.json`](./bench/results/tournament.json); reproduce with `bench/run-bt.ts`.

![Tournament results](./assets/tournament.svg)

| method | fidelity ability [95% CI] | legibility ability [95% CI] | flagged terms | non-native rate | overloaded folds | tokens/doc | calls/doc |
|---|---|---|---|---|---|---|---|
| isogloss | -0.07 [-0.51, +0.36] | +0.22 [-0.19, +0.72] | **1.4** | **1.3%** | **0.2** | 6,374 | 4 |
| direct: advanced | -0.33 [-0.78, +0.07] | **+0.65** [+0.23, +1.20] | 4.1 | 3.9% | 0.7 | 2,431 | 1 |
| direct: basic | **+0.39** [+0.03, +0.85] | -0.88 [-1.48, -0.48] | 5.4 | 4.8% | 0.8 | 743 | 1 |

The result is honest, not flattering, and each row teaches something:

- **Judged legibility: the machinery's context wins, the machinery's gate doesn't add on top.** Both context-rich modes crush the one-liner (isogloss beats basic 14-6 head-to-head; advanced beats basic 18-2). Between the two rich modes the judge is close to indifferent (advanced over isogloss 11-9, well within noise).
- **Judged fidelity: the basic rewrite wins by moving least.** It has the lowest embedding-space semantic loss (0.157 vs 0.19-0.20) because it barely transforms the text - and a judge comparing rewrites against a frozen takeaway rewards literalism. This is the fidelity-legibility frontier made visible: you cannot maximize takeaway-literalism and distribution shift at once. Basic buys its fidelity win with a decisive last place on the dimension the rewrite exists for.
- **Measured legibility: isogloss dominates, and this is the column the judges can't see.** 1.4 flagged terms per rewrite vs 4.1 / 5.4; non-native rate 1.3% vs 3.9% / 4.8%; overloaded folds 0.2 vs 0.7 / 0.8. The divergence between the deterministic measurement and the persona-judge preference is itself a finding: an LLM role-playing your reader tolerates residual jargon that the frequency math still counts. If your requirement is an *auditable* distribution shift (collision count zero, fold budget respected, deltas in a sidecar), only the pipeline produces it - the direct modes produce prose and a shrug.
- **The gate ran hot: 10/10 first passes were revised.** The single-judge fidelity gate as shipped dissented on every first attempt, so every isogloss candidate above is a post-revision text and the method's cost includes the revise. That strictness is a tuning surface, not a law - and it is the likely reason isogloss's *judged* fidelity sits at zero rather than above it (the "make the takeaway unmissable" revision instruction trades subtlety for explicitness).

**Cost verdict**: the full pipeline is ~2.6x the tokens of the advanced one-pass and ~9x the basic one-liner. Pay it when you need the measured guarantee and the audit trail; take `direct: advanced` when you trust the model and just want the good rewrite; use `direct: basic` only when preserving the source's shape matters more than the reader - which is another way of saying it fails the brief.

Caveats stated plainly: n=10 passages, one judge model, one producer model, and BT abilities rank *judge preference* - a proxy for real readers, anchored to a frozen human takeaway on the fidelity side. Intervals above are bootstrap 95% on 60 comparisons per dimension.

### The gate ablation (which component earns what)

An adversarial review of the program correctly noted the tournament cannot separate the pipeline's two components: is the win the *plan*, or the *gate*? The decisive arm is `plan-direct` - the exact isogloss rephrase prompt (plan in context, native lexicon, frozen takeaway), one forward pass, **no gate, no revise** - judged blind, both orders, against the tournament's post-gate candidates. Pre-registered kill condition: if plan-direct ties measured legibility and is not judged worse on fidelity, the gate is dead weight. Full data in [`bench/results/ablation.json`](./bench/results/ablation.json); reproduce with `bench/run-ablation.ts`.

| | plan-direct (ungated) | gated pipeline | verdict |
|---|---|---|---|
| flagged terms (ruler) | 1.2 | 1.4 | tie - **the plan carries measured legibility** |
| non-native rate | 1.29% | 1.32% | tie |
| judged fidelity (head-to-head) | 4 | **16** | **the gate carries judged fidelity** (sign test p ~ 0.01) |
| judged legibility (head-to-head) | 12 | 8 | slight ungated edge, within noise |

The kill condition half-fired and half-held, which is the informative outcome: the measurement-and-plan layer alone gets you the audited vocabulary shift, and the gate-and-revise loop is what makes the takeaway *land* - it beats its own ungated twin 16-4 on the dimension it exists for. This also resolves the tournament's puzzle (isogloss's judged fidelity sitting at zero): against arms that move differently the fidelity read was confounded by movement itself; against its identical-movement twin, the gate's contribution is unambiguous.

### Can the gate see labeled drift? (calibration)

The ablation is a *relative* claim - the gate beats its ungated twin. v0.4 asks the absolute one: given rewrites with **known** drift labels, does the gate's verdict agree with the labels?

The corpus: 40 rewrites over 8 source passages - 20 faithful, 20 each carrying one planted drift across six kinds (quantity changed, hedge dropped, claim strengthened, implication flipped, qualifier omitted, invented specific) - authored by Claude-family agents blind to the instrument, attacked by three adversarial refuter passes, and frozen + committed **before** any scoring. Judge: `openai:gpt-5.6-sol` (label author and instrument from different providers). One retell per item (the retell is strictness-independent), then three adjudication rubrics - `strict` (the shipped v0.2 text, verbatim), `balanced`, `lenient` - score the *same* retell. Pre-registered unlock: some rubric reaches Cohen's kappa >= 0.8 against the frozen labels with a faithful-pass rate in [0.6, 0.95]. Pre-registered falsifier: best kappa < 0.5. Full data in [`bench/results/gate-calibration.json`](./bench/results/gate-calibration.json); reproduce with `bench/run-gate-calibration.ts`.

![Gate calibration](./assets/gate-calibration.svg)

**The falsifier fired.** No rubric on the retell channel separates strictness from accuracy - the dial trades pass rates without buying agreement:

| rubric | kappa [95% CI] | faithful rewrites passed | labeled drift caught |
|---|---|---|---|
| strict (shipped) | -0.05 [-0.25, +0.10] | 5% | 90% |
| balanced | 0.00 [-0.25, +0.25] | 20% | 80% |
| lenient | 0.15 [0.00, +0.30] | 100% | 15% |

The shipped rubric sits *below chance*: it rejects 95% of faithful rewrites while catching 90% of drift, which is what a coin that almost always says "fail" looks like. A post-hoc 2x2 diagnostic (exploratory, on the now-spent corpus - it can attribute the failure but cannot pass any gate) crossed the **reference** the adjudicator compares against (frozen two-sentence takeaway vs full source) with the **channel** (retell vs direct adjudication of the candidate):

| kappa | retell channel | direct adjudication |
|---|---|---|
| vs frozen takeaway | 0.00 | 0.25 |
| vs full source | 0.05 | **0.75** [0.55, 0.95] |

Two lossy stages, and they are complementary: the takeaway reference is so compressed that faithful source details read as inventions against it, and the retell channel compresses away most of the planted drift before the adjudicator ever sees it. Fixing either alone leaves kappa near zero; fixing both - adjudicate the candidate **directly against the full source** - reaches kappa 0.75 at a 90% faithful-pass rate ([`bench/results/gate-diagnostic.json`](./bench/results/gate-diagnostic.json); `bench/run-gate-diagnostic.ts`). That cell is the rebuild design. Because it is post-hoc on a spent corpus it confirms nothing by itself: the tree's gate-tuning node holds the confirmatory bar (fresh frozen corpus, kappa >= 0.8, faithful-pass in [0.6, 0.95]) and its falsifier stays live.

Until that lands, read `verifyEquivalence` as measuring "does a compressed retell match a compressed takeaway" - a strict-but-noisy proxy biased toward false rejection. The bias is the cheap direction (a wrongly-rejected rewrite costs a revise, not a published drift), but it is not free: the tournament's 10/10 first-pass revision rate is consistent with exactly this over-rejection. The rubrics ship as `ADJUDICATION_RUBRICS` with a `strictness` option on `verifyEquivalence`, and the two stages are exported separately (`retellOnce`, `adjudicateRetell`) so the direct-adjudication rebuild is a composition, not a fork.

**The confirmatory run landed in the pre-registered middle.** `adjudicateAgainstSource` ships the diagnostic's winning rubric verbatim (pinned by a regression test), and its confirmatory bench ran on a fresh frozen corpus - 10 new passages in disjoint domains, 30 faithful / 30 drift, drift kinds balanced, committed before scoring ([`bench/drift-pairs-v2.json`](./bench/drift-pairs-v2.json)). Result: **kappa 0.60 [0.43, 0.77]**, drift catch 30/30, faithful-pass 0.60 ([`bench/results/gate-confirmatory.json`](./bench/results/gate-confirmatory.json); `bench/run-gate-confirmatory.ts`). Neither the unlock (kappa >= 0.8) nor the falsifier (kappa < 0.5) triggered, so the node stays `building`. A post-hoc label audit explains where the agreement went: at least 3 of the 12 rejected "faithful" rewrites *mechanically* contain the corpus's own drift kinds (one drops "customer" from "US customer accounts", one drops a p99 qualifier, one invents a "previous owner" the source never mentions) - the corpus generators planted more drift than they labeled and the referee pass (zero kills of 60 candidates) missed it, so the measured kappa is attenuated by label noise concentrated in the faithful class. Per protocol that observation cannot rescue the run: no post-hoc relabeling, corpus v2 joins the spent pile, and the stated next iteration fixes the *labeling apparatus* (a mechanical commitment-differ referee that walks every quantity, hedge, qualifier, and named actor) rather than the gate, whose design is unchanged for the v3 attempt.

**The v3 confirmatory improved every axis and landed middle again.** Corpus v3 ([`bench/drift-pairs-v3.json`](./bench/drift-pairs-v3.json)) added the commitment-differ referee (5 chunks, ~11 commitments enumerated per item, veto not vote) plus generator-side commitment inventories, on 10 fresh domains disjoint from both spent corpora. Result: **kappa 0.667 [0.50, 0.83]**, drift catch 29/30, faithful-pass 0.70 ([`bench/results/gate-confirmatory-v3.json`](./bench/results/gate-confirmatory-v3.json)) - inside the faithful-pass band, still short of the kappa 0.8 unlock. The label audit repeated its v2 finding at higher yield: at least 5 of the 9 rejected "faithful" rewrites mechanically contain unlabeled drift, led by a generator template error that added a "critical" qualifier to the exception clause in *all three* faithful variants of one passage (the source requires only "no other detection path"), plus a dropped "long-lived"/"nominal" qualifier pair and a hedged claim re-asserted flat. That is the third consecutive dataset where the adjudicator out-adjudicates its label apparatus: the measured kappa is a floor attenuated by faithful-class label noise, and no LLM-referee stack so far labels at the subtlety level the judge reads at. v3 joins the spent pile unrescored; the stated v4 iteration upgrades the differ for rewrite-side additions, hedge-force shifts, and template replication, and pre-registers blind operator adjudication of judge-label disagreements (the operator sees source + rewrite only, never the judge verdict or the frozen label) as the label authority for contested items - the standard adjudicated-disagreement design, which breaks the label-noise ceiling without letting the instrument grade itself.

## The frontier dial

The tournament made the fidelity-legibility trade visible; the dial picks your point on it. `lambda` in `[0,1]` (five named presets) sets how much semantic movement the rewrite spends buying legibility:

| preset | lambda | which terms enter the plan | what happens to the author's words |
|---|---|---|---|
| `verbatim` | 0 | collisions only | preserved; collisions disambiguated in place |
| `conservative` | 0.25 | + jargon | preserved; jargon glossed, not replaced |
| `balanced` (default) | 0.5 | + jargon | standard routing: recurring terms glossed, incidental ones replaced |
| `native` | 0.75 | + audience-rare plain English | moved into the audience's own vocabulary |
| `immersive` | 1 | everything non-native | written as a fluent member of the audience would have written it |

One invariant is worth stating in bold: **lambda never touches the fidelity gate.** The dial adjusts how far the rewrite travels - which standings are treated, whether routing preserves or substitutes, how strong the movement directive is, how much native lexicon is injected - and the blinded verifier applies the same standard at every point. Fidelity is a constraint, not a preference, at every lambda.

```bash
npx isogloss shift doc.md --audience pe-partner --takeaway "..." --frontier native
npx isogloss plan  doc.md --audience pe-partner --frontier 0.85     # any number in [0,1]
```

### The sweep, measured

Same protocol as the tournament (same producer, cross-provider gate, blind pairwise BT in both orders, two dimensions never averaged), 10 passages x 5 presets, all outputs re-measured with the *same* balanced-frontier ruler so the deterministic columns are comparable. Provenance run 2026-08; full data in [`bench/results/frontier.json`](./bench/results/frontier.json); reproduce with `bench/run-frontier.ts`.

![Frontier sweep](./assets/frontier.svg)

| point | fidelity ability [95% CI] | legibility ability [95% CI] | flagged (ruler) | non-native | semantic loss | gate 1st-pass |
|---|---|---|---|---|---|---|
| verbatim | -0.69 [-1.09, -0.34] | -1.67 [-2.19, -1.17] | 5.7 | 7.7% | 0.076 | 1/10 |
| conservative | **+0.36** [+0.01, +0.73] | -1.60 [-2.20, -1.20] | 7.2 | 7.4% | 0.072 | 1/10 |
| balanced | +0.08 [-0.27, +0.44] | +1.24 [+0.81, +1.64] | **1.9** | **1.7%** | 0.200 | 0/10 |
| native | +0.16 [-0.20, +0.52] | **+1.29** [+0.90, +1.76] | 2.5 | 2.3% | 0.203 | 0/10 |
| immersive | +0.08 [-0.28, +0.47] | +0.74 [+0.30, +1.27] | 2.0 | 1.6% | 0.226 | 1/10 |

What the sweep actually shows:

- **The dial is real, and it moves in regimes, not degrees.** The five presets collapse into two measured regimes split exactly where the routing bias flips from *preserve* (gloss the author's words) to *move* (substitute the audience's): semantic loss steps 0.07 -> 0.20, flagged terms step ~6-7 -> ~2, and judged legibility jumps from decisively negative to decisively positive (non-overlapping CIs). Within a regime, adjacent presets are statistically indistinguishable at n=10 per point.
- **Fidelity-to-words is not fidelity-to-meaning.** The naive expectation - verbatim maximizes fidelity - is *inverted*: verbatim is the **worst** judged-fidelity point (CI excludes zero) and conservative is the best. A takeaway wrapped in vocabulary the reader cannot parse does not land, so takeaway-carriage peaks at small-but-nonzero movement. Wrong if this inverts on a larger corpus; the tree records it as a standing re-test.
- **Legibility peaks before the end of the dial.** Immersive buys the most movement (loss 0.226) yet judges it below balanced/native - past the point where the audience's vocabulary is fully adopted, further movement is churn, not legibility. The frontier has an interior optimum, which is why it is a dial and not a boolean.
- **The gate is lambda-independent, as designed.** First-pass rates are uniformly hot (the same tuning surface the tournament found); no lambda point relaxes or tightens the verifier.

## Usage

### CLI

```bash
# Deterministic diagnosis + plan (no API calls)
npx isogloss plan doc.md --audience pe-partner            # or a path to your own audience JSON
npx isogloss plan doc.md --audience pe-partner --baseline norvig   # older ambient baseline

# Full loop: plan -> rephrase -> blinded cross-provider verify
export OPENAI_API_KEY=... ANTHROPIC_API_KEY=...
export ISOGLOSS_PRODUCER=anthropic:<model>
export ISOGLOSS_JUDGES=openai:<model>                     # differ in provider from the producer
npx isogloss shift doc.md --audience pe-partner \
  --takeaway "What the reader must walk away believing."

# Pick the operating point on the fidelity-legibility frontier (see "The frontier dial")
npx isogloss shift doc.md --audience pe-partner --takeaway "..." --frontier native

# One-pass baselines (no gate - see "Three modes")
npx isogloss direct doc.md --audience pe-partner --mode basic|advanced

# Collision geometry: is a term an untrue analogy across two registers?
export ISOGLOSS_EMBEDDER=openai:<embedding-model>
npx isogloss collide falsified holdout prior --registers "a lawyer,a research scientist"

# Build an audience model from someone's real writing
npx isogloss audience-from-corpus blog/*.md --id acme-cto --out acme-cto.json
```

Model ids are deliberately configuration, not code: any model name hard-coded here would be stale in months. Every `shift` writes a JSON sidecar (`<file>.isogloss.json`) with the full plan, edits, verdicts, and deltas.

### Library

```ts
import {
  fromText, unionTables, zipfOfMax,          // distribution algebra
  parseAudienceModel, mergeAudiences,        // audience models (composable)
  buildPlan,                                 // measure + route + fold accounting
  frontierPolicy, frontierPresets,           // the fidelity-legibility dial
  rephrase, scanBanned, scanFrozen,          // audience-grounded rewriting
  verifyEquivalence, legibilityDelta,        // the two-sided gate
  retellOnce, adjudicateRetell,              // its stages, separable (see gate calibration)
  openAiLlm, anthropicLlm, usageLedger,      // structured-output adapters + token accounting
  openAiEmbedder, sweepCollisions,           // embedding layer (see below)
  mapAcrossBoundary, semanticLoss,
  audienceFromCorpus, distinctiveTerms,      // audiences from real writing
  conceptManifoldReport, manifoldPlanLines,  // conceptual-manifold treatment
  directRephrase,                            // one-pass baselines
  fitBradleyTerry, bootstrapAbilities,       // tournament math
} from 'isogloss'
import { loadAmbientBaseline, loadPreset, embedLexicon } from 'isogloss/node'

const audience = await loadPreset('pe-partner')
const ambient = await loadAmbientBaseline() // wordfreq large_en (2021-frozen), cached locally
const plan = buildPlan(sourceText, audience, ambient)
```

Everything exported from the root is pure computation (browser-safe). Node-only helpers (baseline download/cache, preset loading, lexicon caching) live in `isogloss/node`.

### Audience models

An audience model is reviewable JSON, not prompt prose: a persona card, native-vocabulary tiers (what the ambient baseline underrates for this reader), collision terms with their misreadings, banned phrases, a known-concept list, per-fold quanta budget, and the rich-content channels the delivery surface supports (`plaintext | hovertext | hover-viz | mid-prose-viz | interactive | link-out`).

Audience models **compose**: lexical tables union as a weighted monoid; `mergeAudiences` is vocabulary-additive and capacity-conservative (min quanta budget, channel intersection). Build synthetic audiences from parts - a career layer + a domain layer + a register layer - instead of hand-writing each one.

Collisions compose by **sense, not by surface form** (v0.5). A misreading is a relation between a term and a reader, so the same word can arrive from two source audiences carrying two different misreadings, and both are true of the merged reader: across the four shipped presets, `prior`, `holdout`, and `regression` each do exactly this (a PE partner reads `holdout` as *a party refusing to sign*, an exec as *a person refusing to cooperate*). Keying the merge on the term alone kept whichever came first and silently dropped the other, which is precisely the case merging exists to serve - a term only becomes ambiguous *across* audiences when the audiences disagree about it. `mergeAudiences` now keys on `(term, misreadAs)` (18 of 23 collisions survive a four-preset merge, against 15 before), `collisionMap` returns every sense, and `routeTerm` names all of them in the disambiguation it asks for. Plans over a single unmerged audience are unchanged. The model's `substituteWith` is also wired now: it reaches `RoutedTerm.target` structurally, not only as prose in the rationale, so a consumer can enforce the sanctioned replacement instead of hoping the rephraser reads the sentence.

Shipped presets: `ambient-english`, `pe-partner`, `software-engineer`, `general-exec`.

## Audiences from a real corpus

Synthetic personas are a prior; a person's actual writing is evidence. Feed `audience-from-corpus` someone's blog, public social posts, or work documents and get a **described** target distribution instead of a guessed one:

```ts
import { audienceFromCorpus } from 'isogloss'
import { loadAmbientBaseline } from 'isogloss/node'

const { audience, table, distinctive } = await audienceFromCorpus(llm, {
  id: 'acme-cto',
  texts: blogPosts,                  // their words, as written
  ambient: await loadAmbientBaseline(),
})
```

Two things happen, one deterministic and one described:

1. **Deterministic**: the corpus becomes a frequency table (same monoid union as everything else), and `distinctiveTerms` extracts the register's fingerprint - terms **common in their field, rare in ambient English** (corpus zipf >= 3.3, positive lift over ambient). Those land in the audience's native tier: words you can use freely with this reader that a generic model would flag as jargon.

2. **Described**: an LLM reads corpus excerpts and drafts the parts frequency math cannot see - persona card, candidate collision terms with the reader's likely misreading, known concepts. This part is a hypothesis and is marked as such; the lexicon is not.

![The isogloss boundary](./assets/zipf-boundary.svg)

The emerald region is the point: an audience *is*, to first approximation, the set of terms it keeps that the ambient world does not. That set is small (hundreds of terms, not thousands), which is what makes the embedding treatment below affordable.

## The embeddings layer

v0.1 was purely lexical - Zipf arithmetic plus declared collision lists, no dense vectors anywhere. v0.2 adds them, because collisions have a **geometric signature** that frequency math is blind to.

### Collisions are untrue analogies

Take a term `t` and a register `X`. Embed the term bare, and embed it under a register prefix, and subtract:

```
r_X(t) = embed("X: t") - embed(t)        // the register's "pull" on the term
```

`r_X(t)` is the direction the register bends the term away from its ambient meaning. Now compare two registers:

```
collision:  r_lawyer("falsified")    diverges from  r_scientist("falsified")
stable:     r_scientist("load-bearing")  parallels  r_architect("load-bearing")
```

A **collision** is a term whose pulls diverge - the two registers are not using the same analogy. A **stable** term is pulled the same direction by both fields: *load-bearing* means "the thing that fails first if you remove it" to a structural engineer and to a systems architect. Same conceptualization, different domain - a *true* analogy.

![Collision geometry](./assets/collision-geometry.svg)

`sweepCollisions` computes three statistics per term, each z-scored against register-stable anchor terms embedded under the same register pair (which cancels prefix artifacts):

| statistic | order | question it answers | calibration verdict (n=64, below) |
|---|---|---|---|
| `crossRegister` | zeroth | do the two register readings land far apart? | **confirmed** - carries the class |
| `didDistance` | diff-in-diffs | do the residual pulls point different directions? | dead at chance - diagnostic only |
| `firstOrderA/B` + asymmetry | first | how far does each register bend the term from ambient - and is the bend one-sided? | max bend confirmed; asymmetry dead |

```ts
const { scores } = await sweepCollisions(embedder, ['falsified', 'holdout', 'prior'], {
  registerA: 'a lawyer',
  registerB: 'a research scientist',
})
```

### Does the geometry actually understand analogies? (calibration)

Measured, not asserted - and measured twice, because the first pass had a confound worth respecting. The v0.2 corpus (6 collisions vs 6 stable terms) let each collision carry its own natural register pair while the stable terms shared one, so a statistic could "win" partly by measuring **pair distance**, not term behavior. A matched-pair re-score kept cross-register alive (0.833/0.722) but left DiD unresolved at n=12 ([`bench/results/calibration.json`](./bench/results/calibration.json)).

The n=64 experiment settles it. Four register-pair blocks (lawyer/scientist, exec/ML-engineer, structural-engineer/software-architect, clinician/statistician), each with 8 collision + 8 stable terms generated and then attacked by three adversarial refuter passes (usage, divergence, confusability lenses; majority vote to keep). Every comparison is **within-block** - both classes scored under the same register pair, same anchors - so the confound is removed by construction. Pooled within-block AUC, stratified bootstrap 95% CI, `text-embedding-3-large`; full data in [`bench/results/calibration-blocks.json`](./bench/results/calibration-blocks.json); reproduce with `bench/run-calibration-blocks.ts`.

![Calibration results](./assets/calibration.svg)

| statistic | minimal probes | described probes | verdict |
|---|---|---|---|
| cross-register distance | **0.875** [0.773, 0.953] | **0.898** [0.813, 0.969] | confirmed |
| first-order max bend | **0.797** [0.672, 0.898] | **0.863** [0.762, 0.945] | confirmed |
| diff-in-diff (DiD) | 0.398 [0.270, 0.539] | 0.500 [0.359, 0.652] | **dead** |
| first-order asymmetry | 0.445 [0.309, 0.590] | 0.582 [0.438, 0.719] | dead |

- **Cross-register distance is the collision signal.** `dist(embed("X: t"), embed("Y: t"))` separates collisions from stable terms at 0.875-0.898 AUC with the confound designed out. This is the statistic the `collide` CLI and the treatment pipeline should trust.
- **The register's raw bend on the term is a second live signal** (0.797-0.863): how far *either* register pulls the term from its ambient position discriminates on its own.
- **The elegant hypothesis died in the data.** The residual-subtraction DiD - the "untrue analogy" signature this layer was designed around - lands at chance (its minimal-probe point estimate is *below* chance) with CIs spanning 0.5. The geometry does understand that registers bend terms; it does not reliably encode the *direction* of the bend the way the analogy algebra assumed. DiD stays implemented as a diagnostic; it no longer carries the classification, and the tech tree records the demotion as a fired falsifier, not a hedge.

### Translation across the boundary

When a collision is confirmed, `mapAcrossBoundary` does the translation: rank the target audience's candidate vocabulary by embedding proximity to the term. v0.4 measured **which geometry should do the ranking**, on a frozen corpus of 48 cross-register concept pairs plus hard negatives (4 register-pair blocks, zero content-word overlap between paired phrasings - `sequester the jury` / `blind the raters` - authored blind to the instrument, committed before scoring). Four arms cut from one embedding batch; pre-registered falsifier: raw nearest-neighbor >= the shipped register-prefixed arm. Full data in [`bench/results/boundary-mapping.json`](./bench/results/boundary-mapping.json); reproduce with `bench/run-boundary-mapping.ts`.

![Boundary mapping](./assets/boundary-mapping.svg)

| arm | top-3 [95% CI] | top-1 |
|---|---|---|
| raw nearest-neighbor | **0.875** [0.771, 0.958] | 0.500 |
| prefixed source (the v0.3 default) | 0.792 [0.688, 0.896] | 0.458 |
| prefixed both sides | 0.813 [0.708, 0.917] | 0.500 |
| residual-to-residual | 0.333 [0.208, 0.458] | 0.167 |
| *definition as query (v0.5, exploratory)* | *0.917* [0.833, 0.979] | *0.750* |

**The falsifier fired**: raw similarity beat the register prefix in every block (paired top-3 delta -0.083, CI [-0.188, 0.000]). And the residual arm - matching the registers' *bend directions* instead of the terms - collapses to a third of raw, which completes the story the calibration experiment started: the residual channel detects **that** a register bends a term (cross-register distance, AUC 0.875-0.898 above) but not **where the concept lands** in the other register. Concept identity travels in the raw vector; the register pull is a detector, not a map.

So v0.4 flips the default: `mapAcrossBoundary` ranks by raw similarity, and `fromRegister` is an opt-in disambiguator:

```ts
const ranked = await mapAcrossBoundary(embedder, 'holdout', {
  candidates: audienceConceptCloud(peAudience),   // their owned concepts + native lexicon
})
// -> [{ candidate: 'validation on withheld data', similarity: 0.71 }, ...]
```

One honest limit: the corpus's queries were full unambiguous phrasings, so the bench never tested a genuinely ambiguous bare term (`holdout` alone, which needs the author's intended sense pinned). The prefix survives for that case - explicitly unmeasured until an ambiguous-query corpus exists.

#### Would a definition make a better query than the term? (v0.5, exploratory)

The corpus has always carried a third column nothing read: every pair's `concept`, a register-neutral hyperliteral definition of what the two phrasings share ("*The default position that is taken as true until the challenging side produces enough contrary evidence to displace it*" for `rebuttable presumption` / `the null hypothesis`). If cross-register mapping should pivot through a definition rather than through the source term, that column is the pivot, already written and already frozen. A fifth arm embeds it. Four API calls, ~800 extra tokens.

![Definition as pivot](./assets/definition-pivot.svg)

It is the strongest arm in the bench - top-1 0.750 against raw similarity's 0.500, mean rank 1.77 against 2.58 - and that number should be discounted twice before anyone believes it.

**It cannot confirm anything.** The four arms above spent this corpus; raw similarity's 0.875 was a known quantity when the fifth arm was written, so the arm was scored against a number its author could see. Pre-registered as exploratory for that reason, and it stays exploratory whatever it returns.

**And the definitions are oracle definitions.** The generator authored `(concept, termA, termB)` as one triple, so every definition was written by someone who already knew the answer; in production the pivot would have to be *generated* from the source term alone, with the target out of view. This arm measures the pivot's ceiling, not the pivot. That inverts the usual direction of inference: a loss would have been decisive (an oracle definition that cannot beat a bare term settles it), and a win is not evidence of operational value. The `leakage` block quantifies the bias by content-stem overlap - 12 of 48 definitions share a stem with their target, 11 with their source, roughly symmetric, which is the reassuring direction - and every arm is re-scored on the 36 queries with no target overlap at all.

**Verdict by the pre-registered rule: ambiguous.** The kill (definition top-1 <= raw top-1 on the clean subset) did not fire: 0.694 against 0.556. The advance was not earned either: the paired top-3 interval is [-0.028, +0.167] and includes zero. That pre-registration picked the wrong statistic and it is worth saying so rather than quietly switching - top-3 had 14% headroom left above the baseline on this corpus, so it cannot resolve much of anything, while top-1 had 44%. On top-1 the gap is +0.139, but that statistic was chosen after seeing the first one fail, so the interval is drawn dashed and claims nothing.

The result worth carrying forward is not the pooled number, it is that **the pooled number hides the effect**. Per register pair the pivot helps most exactly where the bare terms retrieve worst - structural-engineer/software-architect goes 0.111 -> 0.556 - and it is *negative* in the one block where raw retrieval was already strongest (lawyer/scientist, 0.800 -> 0.700). The failures say the same thing from the other side: `changing market conditions` -> `distribution shift` falls from rank 1 to rank 7, because the definition abstracted away the surface overlap that made the bare term trivial to match. So the mechanism on offer is narrower and more testable than "definitions are better queries": a definition pivot buys accuracy by discarding surface form, which is a gain when the surface forms disagree and a loss when they agree. A confirmatory run needs a fresh corpus, **generated** rather than oracle definitions, top-1 as its primary statistic, and that interaction as its pre-registered hypothesis. That run is the next section.

#### The confirmatory trial: the advantage was the oracle (v0.5)

Everything above is exploratory by construction, so it was re-run properly: a second corpus of 46 pairs over four register pairs sharing no register with the spent four (fire-ground incident command / software incident response, poker / financial risk, research librarian / DBA, chef / physical chemist), authored geometry-blind by a Claude-family model, attacked by three adversarial referee lenses, trimmed by vote, and **committed before the trial's first embedding call**. The criteria were committed before the corpus existed. Definitions come in two flavours on the same corpus: the corpus's own, written with both terms in view, and one **generated from the source term alone** with the target withheld - the only way a pivot can be produced in use. Full data in [`bench/results/definition-pivot-trial.json`](./bench/results/definition-pivot-trial.json); reproduce with `bench/build-term-pairs-v2.ts`, `bench/build-generated-definitions.ts`, `bench/run-definition-pivot-trial.ts`.

![Definition pivot trial](./assets/definition-pivot-trial.svg)

| arm | top-1 [95% CI] | top-3 | mean rank |
|---|---|---|---|
| definition, author knew the answer | **0.870** [0.783, 0.957] | 0.891 | 1.63 |
| definition, generated from the term alone | 0.696 [0.565, 0.826] | 0.891 | 2.22 |
| the bare source term | 0.674 [0.543, 0.804] | **0.913** | **1.80** |
| register prefix on both sides | 0.457 [0.326, 0.587] | 0.913 | 1.87 |
| register prefix on the source | 0.435 [0.304, 0.565] | 0.870 | 2.59 |

**The primary is ambiguous and stays ambiguous.** Generated definition minus bare term is **+0.022**, CI [-0.130, +0.174]. The kill did not fire, the advance was not earned, and this time no second statistic is available for promotion - the pre-registration said so before the numbers existed, precisely because promoting one is what v0.5 did.

**The oracle premium is the finding.** Knowing the answer minus generating it is **+0.174**, CI [+0.065, **+0.304**] - excluding zero. Same corpus, same candidates, same instrument, same batch: the only difference is whether the definition's author had seen the target term. So the v0.5 headline decomposes cleanly. Its apparent advantage over the bare term was oracle authorship, not the pivot; and the level shift between the two runs (bare-term top-1 0.500 there, 0.674 here) was the corpus. Both objections that made the first result undecidable are now separately measured.

**The interaction is the right shape and not enough of it.** Spearman rho between how alike the two registers' terms already are and how many ranks the pivot gains is **-0.19**, Bonferroni-corrected 97.5% interval [-0.54, +0.17]. Predicted sign, interval includes zero. The reason is visible in the panel and is a design flaw rather than bad luck: 27 of 46 queries gain exactly zero ranks, so the correlation is computed mostly over ties. Testing this properly needs a design where every query moves - graded relevance, or a candidate set large enough that rank is not floored at 1 - not more pairs of the same kind.

**And the v0.4 falsifier replicated, harder.** The shipped register prefix comes in at **-0.239** against the bare term, CI [-0.370, -0.109]. On the spent corpus that falsifier fired at top-3 with an interval touching zero (-0.083, [-0.188, 0.000]); on fresh data it is unambiguous. The v0.4 decision to make raw similarity the default was right, and it is now replicated on a corpus that had nothing to do with it. This was not a pre-registered test here, so it is drawn dashed and reported as a replication rather than a result.

Two of the 46 pairs turned out to be degenerate - `the incident` paired with `the incident`, and `incident commander` with `incident commander (IC)` - which the overlap referee was told to catch and did not. They hand the bare-term baseline a free exact match, so excluding them *helps* the treatment arm, which is exactly why the frozen verdict stands. [`bench/analyze-pivot-sensitivity.ts`](./bench/analyze-pivot-sensitivity.ts) recomputes on the committed rows with a score-free exclusion rule (never re-embedding, since re-embedding would move the numbers - see below) and reports it as post-hoc: the primary goes to +0.046, CI [-0.114, +0.205], still ambiguous; the interaction to rho -0.17, still not confirmed. The defect does not carry the result.

**Where that leaves the idea.** The pivot is not shippable as a default and it is not dead either. The ceiling is +0.196 over the bare term and a target-blind generator captures 11% of it, so the open question is the generator, not the geometry. The failures say what is missing: asked to define `it won't mix in / oil and water don't blend` with no target in view, the generator returned *people or ideas being fundamentally incompatible* - the metaphorical sense, not immiscibility. The oracle definition knows which sense has a counterpart because it was written from the pair. That makes a sharper and cheaper next experiment than "better definitions": give the generator the target **register** while still withholding the target **term**. If the gap closes substantially, the binding constraint was sense selection; if it does not, the oracle premium is leakage the stem-overlap measure failed to catch and the pivot is finished.

#### One arm does not reproduce, and the reason is not the arithmetic (v0.5)

Re-running an unchanged bench, the four original arms came back to the bit **except** `residual-to-residual`, which moved on 4 of 48 queries (top-1 0.167 -> 0.188) with no code change on its path. A first pass at this attributed it to the residual being a difference of two near-parallel vectors, amplifying noise the direct-cosine arms never see. Measurement says that is wrong on both halves, so `bench/run-embedding-stability.ts` records what is actually happening.

![Embedding stability](./assets/embedding-stability.svg)

It is **not floating point**. Embedding the same text twice returns components that differ by up to 6.9e-3; float32 rounding at those magnitudes is ~6e-10, seven orders of magnitude too small. The provider is not returning a deterministic function of the input. Four conditions separate the candidate causes - same batch sent twice, a batch with one extra segment appended, and every text embedded alone - and they all produce drift of the same order, with *which* condition is largest changing from block to block. So plain call-to-call variance accounts for it; neither batch composition nor batch size adds a separable effect, and freezing batch composition would buy nothing.

The amplification is also real but too small to matter: `|residual|` is 0.65 to 0.73 against `|raw|` 1.0, a factor of 1.4 to 1.5, and the resulting score noise (5.6e-3) is the same order as every other arm's (3.0e-3 to 4.8e-3). Every arm sees this noise. What separates them is the **rank margin** - the gap from the true target to whichever candidates flank it, since that is the smallest perturbation that can move the reported rank. The four stable arms put the target at median rank 1 or 2 with margins 4x to 14x the noise; `residual` puts it at **median rank 7 with a margin 0.8x the noise**, and 64.6% of its queries sit within one noise-width of a flip. Its irreproducibility is a symptom of its low accuracy rather than a separate defect.

**No score quantizer fixes it, and asking how small one would need to be is the wrong question** - the feasible window `2 x noise < q < smallest gap worth keeping` is empty for every arm, because the required step is 14x to 34x the gaps it must preserve. The sweep is not even monotonic: raw nearest-neighbor is stable at `q <= 1e-4` and *acquires* a disagreement at 1e-3, since quantization creates ties that the positional tie-break then resolves against the true order. At the coarsest step swept, `residual` still has not stabilised and top-1 has moved by up to 0.06 across arms in both directions - reproducible and uninformative. The fix is a content-addressed embedding cache (`hash(model, text) -> vector`) plus a committed digest so drift is detected rather than absorbed. The reusable rule: an arm whose median rank margin is under ~4x the observed score noise should not be expected to reproduce, and that ratio costs a few cents to measure before publishing any ranking.

### The retained lexicon (direct distances, no re-embedding)

The distinctive-terms region from the corpus section is small enough to embed **once** and keep:

```ts
import { embedLexicon } from 'isogloss/node'
const vectors = await embedLexicon(embedder, distinctive.map((d) => d.term), {
  cachePath: '.cache/acme-cto.lexicon.json',
})
```

After that, every mapping or collision check against this audience is vector arithmetic on disk - no API calls. The retained vectors are **raw** term embeddings, not register residuals - the boundary-mapping measurement above is why: raw similarity is what carries concept identity across registers, so raw vectors are what the lexicon must store. And the cost ceiling is a non-issue at any scale that matters: the entire wordfreq `large_en` vocabulary is 321,180 words; at roughly 1.3 tokens per word that is ~420k embedding tokens, about **$0.05** at current large-embedding prices to embed *every English word* once. A per-audience lexicon of a few hundred terms is a rounding error, which is why "embed the distinctive terms and retain them" is the default recipe, not an optimization.

### Semantic loss, directly

The fidelity judge is one measurement of meaning preservation; `semanticLoss` is the cheap geometric complement - cosine distance between the source and rewrite document embeddings:

```ts
const loss = await semanticLoss(embedder, sourceText, rewriteText)  // 0 = same meaning-position
```

It cannot replace the judge (a rewrite can stay close in embedding space while inverting one load-bearing negation), but it is a free early-warning signal, and the tournament below reports it per method.

## Conceptual manifold

The lexical layer asks "does the reader keep this *word*?" The manifold layer asks the deeper question: "does the reader own this *concept*, under any word?"

![Conceptual manifold](./assets/manifold.svg)

```ts
const report = await conceptManifoldReport(embedder, docConcepts, audience)
// each doc concept -> nearest audience-owned concept + residual (1 - cosine sim)
// weightedResidual = how much of the document's mass lives off the reader's manifold
const lines = manifoldPlanLines(report)   // treatment plan, foreign concepts above 0.75 residual
```

Concepts that land **near** an owned concept get substituted toward it (`distributional shift -> the customer mix changes`). Concepts that land **foreign** (residual above threshold) cannot be substituted - they must be *introduced*, and the report names the nearest owned concept to introduce them through. That is the difference between translating a sentence and teaching a chapter, made numeric.

**The cut is now the measured one (v0.5).** It was 0.6 residual, which is 0.40 cosine - a calibrated prior, never a measurement, and the code said so. The equivalence bench below is the measurement, and it disagrees: its four folds choose 0.2405 / 0.2657 / 0.2619 / 0.2410 similarity, a residual band of [0.734, 0.760]. At 0.6, **35 of the 48 verified equivalents in the frozen corpus score as foreign** - pairs three adversarial referees voted equivalent, routed to a figure instead of the substitution they license. `DEFAULT_FOREIGN_ABOVE` is now 0.75, the fold mean, pinned by a regression test to the band it came from.

The direction is deliberate rather than conservative, because the two errors are not caught by the same things. A false `near` proposes a substitution toward a concept the reader does not own, and the fidelity gate fails closed on it downstream. A false `foreign` spends fold budget on a figure nothing asked for, and **nothing downstream can see it** - the figure is faithful, it is simply unnecessary. Shading back toward 0.6 to be safe buys protection on the guarded side and pays for it on the unguarded one. Two live caveats: the cut is measured over cross-register *term* phrasings and applied to document-concept-vs-owned-concept distance, which is a transfer assumption, not a result; and the diagram ablation has not run, so the layer whose instrument this is remains unmeasured. Re-running `run-diagram-ablation.ts` will not reproduce a pre-0.5.0 run.

v0.4 measured the substitution question directly. Over 80 labeled cross-register pairs from the frozen term-pair corpus (true equivalents as positives, adjacent-concept hard negatives as negatives), a cosine threshold chosen **leave-one-block-out** - picked on three register-pair blocks, applied to the held-out fourth, so the threshold never sees its own test data - classifies concept equivalence at **0.825 accuracy** [0.738, 0.900], pooled AUC 0.869. The pre-registered gate (>= 0.8 on >= 20 pairs) is met, with the caveats recorded in the tree rather than smoothed over: the CI straddles the bar, the hardest block (clinician/statistician) folds at 0.70, and the node's falsifier - surface synonymy that passes the threshold but fails the fidelity gate downstream - is not exercised by this bench and stays live. Full data in [`bench/results/concept-equivalence.json`](./bench/results/concept-equivalence.json); reproduce with `bench/run-concept-equivalence.ts`.

## The diagram treatment

The lexical layer's answer to every problem is another word. That answer runs out exactly where the manifold says it should: above the foreign-concept residual there is no owned concept to substitute *toward*, so the only remaining prose move is `introduce-then-use`, which spends inline budget in a fold that is usually already over cap.

A figure is the treatment with the opposite cost sign, and that is the whole argument for it:

| treatment | effect on a fold's quanta |
|---|---|
| `substitute` | neutral - one term swapped for another |
| `hover-gloss` | free, but passive (the reader must choose to look) |
| `inline-gloss`, `introduce-then-use` | **spends** budget to teach |
| `diagram` | **reduces** it - several novel terms and numbers collapse into one glance |

Two boundaries keep this from being a license to decorate. **Terms never route to a figure; concepts do** - a word is not a diagram, so `routeTerm` is untouched and `routeConcept` carries the new treatments. And **the router decides a figure is owed, not what it shows**: residual geometry measures distance, distance says nothing about shape, so the producer picks from a closed seven-kind menu (`sequence`, `loop`, `threshold`, `magnitude`, `state-space`, `partition`, `mapping`) and a concept with none of those shapes gets prose instead. Keeping that line explicit is what stops the deterministic layer from laundering a taste call as a measurement.

One asymmetry worth stating, because it inverts the collision rule: a foreign concept **may** be left to a hover, where a collision may not. A collision is misread *confidently*, so the reader has no reason to hover; a foreign concept leaves the reader knowing they are lost, which is the state that produces a hover. The exception is load-bearing concepts - hover is opt-in, and a reader who declines it cannot follow the argument at all, so those route to a mid-prose figure or to prose, never to hover.

isogloss emits a figure **spec**, never markup:

```bash
export ISOGLOSS_EMBEDDER=openai:<embedding-model>
npx isogloss shift doc.md --audience pe-partner --takeaway "..." --diagrams
```

```
concepts: <n> extracted, weighted residual <r>; <k> routed to a figure (residual > 0.75)
  [figure:threshold] posterior recalibration -> the floor, and what happens either side of it
```

(The counts are elided rather than updated: the transcript that stood here was produced at the old 0.6 cut, and the input document it ran on was not recorded, so there is no way to re-derive real numbers for it. The format is the claim.)

The root export stays pure computation, so rendering is the caller's choice; `diagramPlacements` turns specs into fold-accounting placements, dropping any whose anchor phrase is absent from the rewrite rather than defaulting it to offset zero.

**Status: `shipped`, not `measured` - the bench is written and has not been run.** The honest reason to distrust the fold numbers until it has: diagram credit is an accounting rule this layer introduced, so "overloaded folds went down" is definitionally available and is not evidence of anything by itself. `bench/run-diagram-ablation.ts` therefore pre-registers the circularity kill as its primary condition - if folds improve while blind judged legibility does not, the layer fails - alongside a decoration kill and a drift-vector kill (a figure can invent a threshold value more confidently than a sentence can, and "figures are held to the prose fidelity standard" is currently instruction text, not enforcement). Every request without a figure plan goes out byte-for-byte as it did before this layer existed, so no result in `bench/results/` describes a different instrument than the one that produced it.

## The ambient baseline (what "normal English" means here)

Every legibility judgment is relative to an ambient-English frequency table. v0.2 changes the default:

- **`wordfreq` (default)**: Robyn Speer's `large_en` list - 321,180 words blended from Wikipedia, subtitles, news, books, general web, Twitter, and Reddit, natively on the same zipf scale this library uses. The data is deliberately **frozen at ~2021**: Speer stopped updating it because the post-LLM web is, in the project's own words, "full of slop generated by large language models, written by no one to communicate nothing" - which corrupts measured *human* frequencies. For estimating a human reader's priors, the freeze is a feature: the table will grow slowly stale, but it will not get actively worse. Fetched at runtime from the tag-pinned source and cached at `~/.cache/isogloss/`; never redistributed by this package. Data license CC-BY-SA 4.0.
- **`norvig` (`--baseline norvig`)**: Peter Norvig's unigram counts from the Google Web Trillion Word Corpus (2006-era). Kept for reproducibility and as a zero-dependency-format fallback; modern vocabulary scores artificially rare on it.

The choice is measurable, not cosmetic: `populace` sits at zipf 3.35 on wordfreq (just above the 3.3 "ordinary word" line) and well below it on Norvig - the two baselines disagree about whether it needs treatment. When a term rides the boundary, the baseline *is* the verdict; pick the one whose reference year matches your reader.

Swap in any custom table via `tableFromTsv` (term<TAB>count columns).

## The tech tree

Where this program is going, as a typed artifact rather than a roadmap paragraph. Terminal goal: **concepts port, words don't** - make communication easier across domains where the ideas are shared but the vocabulary is not.

![Tech tree](./assets/tech-tree.svg)

The tree lives at [`tree/tech-tree.ts`](./tree/tech-tree.ts) as data with rules, not prose with vibes:

- Every node carries a **measurable unlock gate** (what evidence advances it) and a **falsifier** (what evidence kills it). A node without a falsifier is not admitted.
- Statuses are evidence-backed: `measured` requires bench results in-repo, `shipped` requires unit tests, and a structural validator enforces the honesty constraint - nothing built may rest on a planned foundation ([`test/tree.test.ts`](./test/tree.test.ts)).
- Falsifiers here actually run. Five have fired or been exercised and are recorded in the nodes rather than erased: the DiD sub-claim of collision geometry died at the n=64 gate (demoted to a diagnostic); the frontier sweep inverted the naive expectation that verbatim maximizes fidelity (a standing re-test); the gate-ablation kill test ran and *did not* fire (the gate survives on judged fidelity); the gate-calibration falsifier **fired** (no retell-channel rubric reaches kappa 0.5 against labeled drift - the node dropped back to `building` with a direct-adjudication rebuild gate); and the boundary-mapping falsifier **fired** (raw similarity beats the register prefix, so the shipped default flipped to raw and the node records the loss).
- Measured statuses are pinned to the provider model ids in their evidence files; a deprecated or revised model demotes the node to `shipped` until the bench is re-run.
- The tree has survived one adversarial review (2026-08-05: twelve attack classes, self-refutation protocol, verdict admissible) and the seven surviving findings - trophy-gates, apex edges the done-criterion never exercised, a vacuously-passable clause behind a saturated gate, label provenance, evidence staleness, embedder-version decay, dangling anchors - were fixed in the artifact rather than argued with.

The diagram is rendered from the data by [`tree/render.ts`](./tree/render.ts); edit the tree, re-run, and the picture cannot drift from the claims.

## Design notes and limits

- Collision terms are the highest-severity class and are invisible to frequency math by construction. The shipped presets carry hand-curated lists; the embedding sweep is the scalable screen (cross-register and first-order-bend statistics confirmed at n=64; DiD demoted to a diagnostic by the same experiment), and a persona-model sweep remains the highest-precision source.
- v0 plans greedily per finding. The global minimum-energy formulation (joint edit selection under fold constraints) is an open problem, deliberately documented rather than hand-waved.
- Fold caps (~4 novel quanta) are calibrated priors, not laws: ship them advisory, then re-fit from persona-battery overload evidence on your own corpus.
- One judge is a demo; production use wants two judges from two providers (AND-gate). The calibration battery of known-faithful and known-drifted pairs now exists, and the shipped retell design failed it (best kappa 0.15 against labeled drift); the measured fix - adjudicate directly against the full source, kappa 0.75 on the diagnostic - awaits its confirmatory run on fresh data. Until then, trust the gate as a strict noisy filter, not a truth oracle.
- The tournament's legibility judge role-plays the target audience; that is a proxy for real readers, not a measurement of them. The BT abilities rank *judge-preference*, and the fidelity dimension is anchored to a frozen human-written takeaway to keep the proxy honest.

## License

MIT for all code in this repository.

Frequency baseline: [wordfreq](https://github.com/rspeer/wordfreq) by Robyn Speer, data licensed CC-BY-SA 4.0, data through ~2021. The data file is downloaded from the wordfreq repository at runtime and cached locally; it is not bundled or redistributed here.
