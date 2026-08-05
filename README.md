# isogloss

**Audience-legibility engine.** An *isogloss* is the boundary line between two regions that differ in a linguistic feature. This library measures the distance between a document's linguistic distribution and a target audience's, plans the lowest-energy rewrite that closes it, and verifies - with blinded, cross-provider judges - that the intended takeaway survived the move.

```
npm install isogloss
```

## The idea

A document written inside one linguistic community is illegible to another not because the ideas are too hard, but because its **distributions** are wrong for the reader:

1. **Lexical**: its words sit in the wrong region of the reader's Zipf curve. `distributional shift` is a frequent term among ML engineers and a near-zero-frequency term among private-equity partners - who *do* own the same concept under other words (`the customer mix changes`).
2. **Conceptual**: it assumes a prerequisite frontier the reader does not have.
3. **Rate**: it introduces new material faster than a reader's working-memory budget per screenful (roughly 4 novel chunks per fold). Familiar material is free; only novelty spends capacity.

So "make this readable for X" decomposes into measurable operations:

- **Measure**: score every term against an audience-relative frequency table (a composable monoid union of sub-corpora plus typed whitelist tiers); classify each flagged term as `plain` (ordinary English the audience just doesn't write), `jargon` (rare everywhere: a term of art), or `collision` (the dangerous class: the audience *confidently misreads* it - "falsified" read as *forged*, "holdout" read as *a party refusing to sign*. Frequency models cannot see collisions; they must be declared or swept by a persona model). Count novel quanta per fold.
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

## Usage

### CLI

```bash
# Deterministic diagnosis + plan (no API calls)
npx isogloss plan doc.md --audience pe-partner            # or a path to your own audience JSON

# Full loop: plan -> rephrase -> blinded cross-provider verify
export OPENAI_API_KEY=... ANTHROPIC_API_KEY=...
export ISOGLOSS_PRODUCER=anthropic:<model>
export ISOGLOSS_JUDGES=openai:<model>                     # differ in provider from the producer
npx isogloss shift doc.md --audience pe-partner \
  --takeaway "What the reader must walk away believing."
```

Model ids are deliberately configuration, not code: any model name hard-coded here would be stale in months. Every `shift` writes a JSON sidecar (`<file>.isogloss.json`) with the full plan, edits, verdicts, and deltas.

### Library

```ts
import {
  fromText, unionTables, zipfOfMax,          // distribution algebra
  parseAudienceModel, mergeAudiences,        // audience models (composable)
  buildPlan,                                 // measure + route + fold accounting
  rephrase, scanBanned, scanFrozen,          // audience-grounded rewriting
  verifyEquivalence, legibilityDelta,        // the two-sided gate
  openAiLlm, anthropicLlm,                   // structured-output adapters
} from 'isogloss'
import { loadAmbientBaseline, loadPreset } from 'isogloss/node'

const audience = await loadPreset('pe-partner')
const ambient = await loadAmbientBaseline() // Norvig unigram counts, cached locally
const plan = buildPlan(sourceText, audience, ambient)
```

Everything exported from the root is pure computation (browser-safe). Node-only helpers (baseline download/cache, preset loading) live in `isogloss/node`.

### Audience models

An audience model is reviewable JSON, not prompt prose: a persona card, native-vocabulary tiers (what the ambient baseline underrates for this reader), collision terms with their misreadings, banned phrases, a known-concept list, per-fold quanta budget, and the rich-content channels the delivery surface supports (`plaintext | hovertext | hover-viz | mid-prose-viz | interactive | link-out`).

Audience models **compose**: lexical tables union as a weighted monoid; `mergeAudiences` is vocabulary-additive and capacity-conservative (min quanta budget, channel intersection). Build synthetic audiences from parts - a career layer + a domain layer + a register layer - instead of hand-writing each one.

Shipped presets: `ambient-english`, `pe-partner`, `software-engineer`, `general-exec`.

## Design notes and limits

- The ambient baseline is Norvig's unigram counts from the Google Web Trillion Word Corpus (2006-era): modern vocabulary scores artificially rare, which is what native tiers absorb. Swap in any newer `term<TAB>count` table via `tableFromTsv`.
- Collision terms are the highest-severity class and are invisible to frequency math by construction. The shipped presets carry hand-curated lists; a persona-model sweep is the scalable source.
- v0 plans greedily per finding. The global minimum-energy formulation (joint edit selection under fold constraints) is an open problem, deliberately documented rather than hand-waved.
- Fold caps (~4 novel quanta) are calibrated priors, not laws: ship them advisory, then re-fit from persona-battery overload evidence on your own corpus.
- One judge is a demo; production use wants two judges from two providers (AND-gate) plus a calibration battery of known-equivalent and known-divergent pairs before the gate is trusted.

## License

MIT
