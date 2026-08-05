# isogloss

**Audience-legibility engine.** An *isogloss* is the boundary line between two regions that differ in a linguistic feature. This library measures the distance between a document's linguistic distribution and a target audience's, plans the lowest-energy rewrite that closes it, and verifies - with blinded, cross-provider judges - that the intended takeaway survived the move.

```
npm install isogloss
```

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
  - **Fidelity** - a blinded judge *plays the target reader*, retells the candidate in two sentences without seeing the source or the intent, and a separate adjudication compares the retell to the frozen intended takeaway. All judges must affirm (dissent = revise, the cheap error). Judges should come from a **different provider** than the producer: same-family judges share the producer's blind spots.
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

When a collision is confirmed, `mapAcrossBoundary` does the translation: it keeps the **source** register's reading of the term (the author's intended sense - never the target's misreading) and ranks the target audience's candidate vocabulary by embedding proximity:

```ts
const ranked = await mapAcrossBoundary(embedder, 'holdout', {
  fromRegister: 'an ML engineer',
  candidates: audienceConceptCloud(peAudience),   // their owned concepts + native lexicon
})
// -> [{ candidate: 'validation on withheld data', similarity: 0.71 }, ...]
```

### The retained lexicon (direct distances, no re-embedding)

The distinctive-terms region from the corpus section is small enough to embed **once** and keep:

```ts
import { embedLexicon } from 'isogloss/node'
const vectors = await embedLexicon(embedder, distinctive.map((d) => d.term), {
  cachePath: '.cache/acme-cto.lexicon.json',
})
```

After that, every mapping or collision check against this audience is vector arithmetic on disk - no API calls. And the cost ceiling is a non-issue at any scale that matters: the entire wordfreq `large_en` vocabulary is 321,180 words; at roughly 1.3 tokens per word that is ~420k embedding tokens, about **$0.05** at current large-embedding prices to embed *every English word* once. A per-audience lexicon of a few hundred terms is a rounding error, which is why "embed the residual terms and retain them" is the default recipe, not an optimization.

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
const lines = manifoldPlanLines(report)   // treatment plan, foreign concepts above 0.6 residual
```

Concepts that land **near** an owned concept get substituted toward it (`distributional shift -> the customer mix changes`). Concepts that land **foreign** (residual above threshold) cannot be substituted - they must be *introduced*, and the report names the nearest owned concept to introduce them through. That is the difference between translating a sentence and teaching a chapter, made numeric.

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
- Falsifiers here actually run. Three have fired or been exercised and are recorded in the nodes rather than erased: the DiD sub-claim of collision geometry died at the n=64 gate (demoted to a diagnostic); the frontier sweep inverted the naive expectation that verbatim maximizes fidelity (a standing re-test); and the gate-ablation kill test ran and *did not* fire (the gate survives on judged fidelity - see the ablation section above).
- Measured statuses are pinned to the provider model ids in their evidence files; a deprecated or revised model demotes the node to `shipped` until the bench is re-run.
- The tree has survived one adversarial review (2026-08-05: twelve attack classes, self-refutation protocol, verdict admissible) and the seven surviving findings - trophy-gates, apex edges the done-criterion never exercised, a vacuously-passable clause behind a saturated gate, label provenance, evidence staleness, embedder-version decay, dangling anchors - were fixed in the artifact rather than argued with.

The diagram is rendered from the data by [`tree/render.ts`](./tree/render.ts); edit the tree, re-run, and the picture cannot drift from the claims.

## Design notes and limits

- Collision terms are the highest-severity class and are invisible to frequency math by construction. The shipped presets carry hand-curated lists; the embedding sweep is the scalable screen (cross-register and first-order-bend statistics confirmed at n=64; DiD demoted to a diagnostic by the same experiment), and a persona-model sweep remains the highest-precision source.
- v0 plans greedily per finding. The global minimum-energy formulation (joint edit selection under fold constraints) is an open problem, deliberately documented rather than hand-waved.
- Fold caps (~4 novel quanta) are calibrated priors, not laws: ship them advisory, then re-fit from persona-battery overload evidence on your own corpus.
- One judge is a demo; production use wants two judges from two providers (AND-gate) plus a calibration battery of known-equivalent and known-divergent pairs before the gate is trusted.
- The tournament's legibility judge role-plays the target audience; that is a proxy for real readers, not a measurement of them. The BT abilities rank *judge-preference*, and the fidelity dimension is anchored to a frozen human-written takeaway to keep the proxy honest.

## License

MIT for all code in this repository.

Frequency baseline: [wordfreq](https://github.com/rspeer/wordfreq) by Robyn Speer, data licensed CC-BY-SA 4.0, data through ~2021. The data file is downloaded from the wordfreq repository at runtime and cached locally; it is not bundled or redistributed here.
