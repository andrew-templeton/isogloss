/**
 * The isogloss tech tree.
 *
 * Terminal goal: make communication easier across domains where the CONCEPTS
 * are portable even when the WORDS are not. Every node is a capability with
 * a measurable unlock gate (what evidence advances it) and a falsifier (what
 * evidence kills it). A node without a falsifier is a roadmap bullet, not a
 * tech-tree node; none of those are allowed here.
 *
 * Status semantics:
 * - `measured`  built, tested, AND carries bench evidence in bench/results/
 * - `shipped`   built and unit-tested; no bench evidence yet
 * - `building`  in progress this cycle
 * - `planned`   design known, prerequisites not all satisfied or not started
 *
 * Honesty constraint (enforced by validateTree): a node may not outrank its
 * prerequisites - nothing is `measured` on top of a `planned` foundation.
 *
 * Model pinning: every `measured` status is pinned to the provider model ids
 * recorded in its evidence files (producer, judge, embedder). When a pinned
 * model is deprecated or revised, the measurement describes an instrument
 * that no longer exists: the node demotes to `shipped` until the bench is
 * re-run. (Adversary review 2026-08-05, finding A10.)
 */

import { z } from 'zod'

export const NodeStatusSchema = z.enum(['measured', 'shipped', 'building', 'planned'])
export type NodeStatus = z.infer<typeof NodeStatusSchema>

export const TechNodeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  /** What the capability is, in one sentence. */
  summary: z.string(),
  status: NodeStatusSchema,
  /** Node ids that must exist before this one can work. */
  requires: z.array(z.string()),
  /** Tier for layout: 0 = foundations, higher = closer to the terminal goal. */
  tier: z.number().int().min(0),
  /** The measured criterion that advances this node's status. */
  unlockGate: z.string(),
  /** The evidence that would kill or demote this node. */
  falsifier: z.string(),
  /** Repo pointers backing the current status (code, tests, bench results). */
  evidence: z.array(z.string()),
})
export type TechNode = z.infer<typeof TechNodeSchema>

export const TechTreeSchema = z.object({
  goal: z.string(),
  nodes: z.array(TechNodeSchema),
})
export type TechTree = z.infer<typeof TechTreeSchema>

/**
 * Collapsed rank for the honesty constraint: shipped and measured are both
 * "built" - a node may carry bench evidence on top of a merely unit-tested
 * foundation, but nothing built may rest on a planned or in-progress one.
 */
const STATUS_RANK: Record<NodeStatus, number> = {
  planned: 0,
  building: 1,
  shipped: 2,
  measured: 2,
}

/**
 * Structural validation beyond the schema: ids unique, edges resolve, DAG is
 * acyclic, tiers respect edges, and no node outranks a prerequisite.
 * Returns human-readable violations; empty array = valid.
 */
export const validateTree = (tree: TechTree): string[] => {
  const problems: string[] = []
  const byId = new Map(tree.nodes.map((n) => [n.id, n]))
  if (byId.size !== tree.nodes.length) problems.push('duplicate node ids')

  for (const n of tree.nodes) {
    for (const r of n.requires) {
      const dep = byId.get(r)
      if (dep === undefined) {
        problems.push(`${n.id} requires unknown node "${r}"`)
        continue
      }
      if (dep.tier >= n.tier) {
        problems.push(`${n.id} (tier ${n.tier}) requires ${r} (tier ${dep.tier}); edges must go up-tier`)
      }
      if (STATUS_RANK[n.status] > STATUS_RANK[dep.status]) {
        problems.push(
          `${n.id} is "${n.status}" but its prerequisite ${r} is only "${dep.status}"; a node may not outrank its foundations`,
        )
      }
    }
  }

  // Acyclicity via DFS (up-tier edge rule already implies it, but check anyway
  // so the rule can be relaxed later without silently admitting cycles).
  const seen = new Set<string>()
  const inStack = new Set<string>()
  const visit = (id: string): boolean => {
    if (inStack.has(id)) return false
    if (seen.has(id)) return true
    seen.add(id)
    inStack.add(id)
    for (const r of byId.get(id)?.requires ?? []) {
      if (byId.has(r) && !visit(r)) return false
    }
    inStack.delete(id)
    return true
  }
  for (const n of tree.nodes) {
    if (!visit(n.id)) {
      problems.push(`cycle detected through ${n.id}`)
      break
    }
  }
  return problems
}

export const techTree: TechTree = TechTreeSchema.parse({
  goal: 'Concepts port; words do not. Minimal semantic loss with maximal legibility between readers.',
  nodes: [
    // ---- Tier 0: foundations ----
    {
      id: 'ambient-baseline',
      title: 'Ambient English baseline',
      summary: 'A frozen human-English frequency table (wordfreq 2021 blend; Norvig fallback) as the shared prior every register is measured against.',
      status: 'shipped',
      requires: [],
      tier: 0,
      unlockGate: 'Baseline loads, caches, and Zipf-scores a spot-check vocabulary within known bands (unit tests).',
      falsifier: 'Post-2021 usage drift misclassifies common words at a measurable rate (populace-divergence spot checks disagree with contemporary corpora on words the pipeline flags).',
      evidence: ['src/node.ts', 'test/distribution.test.ts'],
    },
    {
      id: 'standings',
      title: 'Term standings',
      summary: 'Tokenize, Zipf-score against audience and ambient tables, and classify every term: native / plain / jargon / collision.',
      status: 'shipped',
      requires: ['ambient-baseline'],
      tier: 1,
      unlockGate: 'Canonical register-offender sentence yields the expected standings with correct source spans (unit tests).',
      falsifier: 'Frequency alone mislabels register: words common in BOTH registers but meaning different things pass as native (this is exactly the collision class; if collisions cannot be caught by the collision list + geometry, standings are blind to them).',
      evidence: ['src/distribution/residual.ts', 'test/plan.test.ts'],
    },
    {
      id: 'audience-model',
      title: 'Typed audience models',
      summary: 'An audience as data: native vocabulary tiers, collision list, reading channels, per-fold novelty budget, banned phrases.',
      status: 'shipped',
      requires: [],
      tier: 0,
      unlockGate: 'Presets parse against the Zod schema; merge is vocabulary-additive and capacity-conservative (unit tests).',
      falsifier: 'Hand-built models disagree with measured lexicons of real members of the audience (corpus-audience node) on the vocabulary that matters.',
      evidence: ['src/audience/schema.ts', 'src/audience/presets/'],
    },
    // ---- Tier 1-2: measurement instruments ----
    {
      id: 'corpus-audience',
      title: 'Audience from corpus',
      summary: 'Scan someone\'s actual writing (blog, work docs) into a measured lexicon + described audience model instead of a synthetic one.',
      status: 'shipped',
      requires: ['ambient-baseline', 'audience-model'],
      tier: 1,
      unlockGate: 'Distinctive-vocabulary extraction achieves recall >= 0.7 against a pre-committed, geometry-blind list of >= 25 register-distinctive terms for a held-out register (list frozen before extraction runs; a spot-audit with no denominator cannot fail and is not a gate).',
      falsifier: 'Extracted audiences produce plans no better than the hand-built preset for the same register (paired plan-quality comparison shows no difference).',
      evidence: ['src/audience/fromCorpus.ts', 'README.md#audiences-from-a-real-corpus'],
    },
    {
      id: 'collision-geometry',
      title: 'Collision geometry',
      summary: 'Embedding subtraction: a register\'s pull on a term, measured against register-stable anchors. A collision is an untrue analogy, measured. Cross-register distance and first-order bend carry the class; DiD was demoted to a diagnostic when it failed the n=64 gate.',
      status: 'measured',
      requires: ['standings'],
      tier: 2,
      unlockGate: 'Matched-block calibration at n >= 64: each signal evaluated separately against pooled within-block AUC with bootstrap CI excluding 0.5; a failing signal takes the pre-registered demotion branch (diagnostic only) and does NOT block the node - the node needs at least one surviving signal. MET 2026-08-05: cross-register (0.875-0.898) and first-order max (0.797-0.863) survive; DiD (0.398-0.500, CI spans 0.5) and asymmetry took the demotion branch.',
      falsifier: 'Cross-register AUC collapses toward 0.5 on fresh register pairs or larger n - then the geometry does not understand register collisions and the standings pipeline loses its measured channel. (The DiD sub-claim already died by this gate at n=64; the demotion is the recorded outcome, not a hedge.)',
      evidence: ['src/embeddings/collision.ts', 'bench/run-calibration-blocks.ts', 'bench/results/calibration-blocks.json', 'bench/results/calibration.json'],
    },
    {
      id: 'boundary-mapping',
      title: 'Boundary mapping',
      summary: 'Map a term across an isogloss boundary: rank register-B candidate vocabulary by embedding proximity - candidate translations, by geometry. Measured 2026-08-06: RAW similarity is the instrument; register-aware variants lose and residual matching collapses.',
      status: 'shipped',
      requires: ['collision-geometry'],
      tier: 3,
      unlockGate: 'As pre-registered 2026-08-06 the unlock (shipped prefixed arm top-3 >= 0.8 AND beats raw NN with CI excluding 0) was NOT met - the baseline won, so the implementation was changed to the winning arm. Re-pass condition for the fixed implementation: raw-similarity top-3 >= 0.8 on a FRESH frozen term-pair block set (this corpus is spent for confirmation - it selected the arm). Label provenance unchanged: frozen + committed before scoring, adversarial referees, geometry-blind.',
      falsifier: 'FIRED 2026-08-06 exactly as pre-registered: raw embedding nearest-neighbor (top-3 0.875) beat the shipped register-prefixed retrieval (0.792, worse in all 4 blocks), and residual-to-residual matching - the mechanism this node was originally designed around - collapsed to 0.333 (delta -0.542, CI far from 0). The residual channel detects THAT a register bends a term (collision-geometry, AUC 0.875-0.898); it does not encode WHERE the term lands. mapAcrossBoundary now defaults to raw similarity; the register prefix survives only as an opt-in for ambiguous collision terms, explicitly unmeasured until an ambiguous-query corpus exists. Live falsifier for the fixed arm: fresh-corpus top-3 lands below 0.8.',
      evidence: ['src/embeddings/collision.ts#mapAcrossBoundary', 'bench/results/boundary-mapping.json', 'bench/term-pairs.json (frozen labels)'],
    },
    {
      id: 'residual-lexicon',
      title: 'Retained lexicon',
      summary: 'Pre-embed each register\'s distinctive vocabulary (rare ambient, common in-register) and retain the RAW vectors - a standing index that turns boundary mapping from per-query calls into direct distance lookups. (Originally scoped to retain residuals; the 2026-08-06 boundary-mapping result killed residuals as the matching key, so the index stores raw embeddings.)',
      status: 'planned',
      requires: ['boundary-mapping', 'corpus-audience'],
      tier: 4,
      unlockGate: 'Indexed lookup reproduces >= 90% of live mapAcrossBoundary top-3 results on a held-out term set, at less than 1% of the embedding calls. Version rule: index entries are keyed by embedder id; cross-version lookups are refused; an embedder change invalidates the index and this gate must be re-passed under the new model.',
      falsifier: 'Index hit rate collapses as the term set grows (precision at top-3 degrades below the live baseline). Separately killed by silent staleness: if the index serves distances across an embedder rotation, every lookup is confidently meaningless - the version rule above is load-bearing, not hygiene.',
      evidence: ['README.md#the-retained-lexicon-direct-distances-no-re-embedding (cost math: whole-vocabulary embedding ~ $0.05)', 'bench/results/boundary-mapping.json (raw vectors, not residuals, are the retained representation)'],
    },
    // ---- Tier 2-3: the rewrite engine ----
    {
      id: 'plan-routing',
      title: 'Deterministic plan + routing',
      summary: 'Pure measurement pass: flag terms, route each to a treatment (substitute / introduce-then-use / hover-gloss / inline-gloss) under channel and fold-budget constraints. No LLM.',
      status: 'shipped',
      requires: ['standings', 'audience-model'],
      tier: 2,
      unlockGate: 'Canonical example routes offenders correctly with spans intact; collisions are never hover-only (unit tests).',
      falsifier: 'Greedy per-term routing measurably underperforms joint optimization over edits under fold constraints (the open minimum-energy formulation beats it on plan quality).',
      evidence: ['src/plan/plan.ts', 'src/channels/routing.ts', 'test/plan.test.ts'],
    },
    {
      id: 'gated-rephrase',
      title: 'Gated rephrase',
      summary: 'Plan-conditioned rewrite with the audience\'s native lexicon injected, verified by blinded cross-provider judges that the intended takeaway survived. Fidelity is a constraint, not a preference.',
      status: 'measured',
      requires: ['plan-routing'],
      tier: 3,
      unlockGate: 'Pre-stated criterion: non-native rate and flagged-term count <= 1/2 of the strongest ungated baseline, with judged fidelity and legibility not worse than that baseline beyond BT-CI overlap, at n >= 10 passages. Tournament evidence: measured legibility met decisively (1.4 flagged / 1.3% non-native vs 4.1 / 3.9% for direct-advanced); judged dimensions inconclusive at n=10. Ablation evidence 2026-08-05: component attribution is now measured - the PLAN carries measured legibility (ungated plan-in-context arm ties: 1.2 vs 1.4 flagged), the GATE carries judged fidelity (gated beats its own ungated ablation 16-4, sign test p~0.01).',
      falsifier: 'The pre-registered kill test RAN 2026-08-05 and did not fire: plan-direct (same prompt, no gate/revise) matched measured legibility within 20% but WAS judged worse on fidelity (4-16), so the gate-and-revise loop is not dead weight and the node stands. The kill condition remains live for re-runs at larger n or behind a calibrated gate. Standing weakness the ruler shares: measured legibility is the pipeline\'s own objective - it must be shown to correlate with blinded persona-judged legibility before it can carry a falsifier rider alone. Mechanism caveat measured 2026-08-06: the retell-vs-takeaway protocol has near-zero discrimination on subtle single-element drift (kappa 0.00-0.15 across rubrics; first-pass 5% on labeled-faithful rewrites), so the gate\'s judged-fidelity contribution operates through unconditional revision pressure, not accurate drift detection - the rebuild lives in gate-tuning.',
      evidence: ['src/rephrase/rephrase.ts', 'src/verify/equivalence.ts', 'bench/results/tournament.json', 'bench/run-ablation.ts', 'bench/results/ablation.json', 'bench/results/gate-calibration.json'],
    },
    {
      id: 'frontier-control',
      title: 'Frontier control',
      summary: 'One dial (lambda in [0,1], five presets) that picks the operating point on the fidelity-legibility trade: which standings enter the plan, whether the author\'s words are preserved or moved, how strong the movement directive is. Never touches the gate.',
      status: 'measured',
      requires: ['plan-routing', 'gated-rephrase'],
      tier: 4,
      unlockGate: 'Sweep across the five presets shows movement rising with lambda (semantic loss, fixed-ruler flagged terms). MET 2026-08-05 in regime terms: preserve-bias points (loss ~0.07, flagged ~6-7, judged legibility CI below zero) vs move points (loss ~0.20-0.23, flagged ~2, CI above zero). Within-regime monotonicity not established at n=10/point. NOT YET ESTABLISHED: gate leak-freedom across lambda - the gate ran saturated (~0-10% first-pass at every preset), and a saturated gate satisfies "lambda-independent" vacuously; that clause is only admissible as evidence once gate-tuning puts first-pass rate in a non-degenerate band.',
      falsifier: 'The dial is decorative: no measurable difference in movement or legibility across lambda (did NOT fire - the regimes separate decisively). Or judged fidelity degrades with lambda behind a CALIBRATED gate - the leak test is committed to a re-run after gate-tuning lands; drawing the leak-freedom conclusion from the saturated-gate sweep is inadmissible. Standing surprise to re-test: judged fidelity PEAKS at conservative, not verbatim - verbatim is the worst fidelity point (CI excludes zero); if that inverts on a larger corpus the movement directives need rework.',
      evidence: ['src/frontier/frontier.ts', 'test/frontier.test.ts', 'bench/run-frontier.ts', 'bench/results/frontier.json'],
    },
    {
      id: 'gate-tuning',
      title: 'Gate calibration',
      summary: 'The fidelity gate ran hot in the v0.2 tournament (10/10 first passes sent to revision). The 2026-08-06 calibration KILLED rubric-strictness tuning as the fix and diagnosed the real flaws; the source-direct rebuild then ran its confirmatory bench on a fresh frozen corpus and landed in the pre-registered middle: kappa 0.60 [0.43, 0.77], drift catch 30/30, faithful-pass 0.60. Neither unlock nor falsifier - the node stays building. A post-hoc label audit mechanically confirmed >= 3 of the 12 rejected "faithful" items actually contain the corpus\'s own drift kinds (a dropped "customer" scope qualifier, a dropped p99 qualifier, an invented "previous owner"), so measured kappa is attenuated by label noise in the faithful class: the corpus apparatus, not the adjudicator, is the current bottleneck. The v3 confirmatory (2026-08-06, corpus regenerated with commitment inventories + a mechanical commitment-differ veto referee) improved every axis and landed middle again: kappa 0.667 [0.50, 0.83], drift catch 29/30, faithful-pass 0.70. Its label audit repeated the v2 finding at higher yield: >= 5 of 9 rejected "faithful" items provably carry unlabeled drift, led by a generator template error that added a "critical" qualifier to all three faithful variants of one passage. Third consecutive dataset where the judge out-adjudicates the label apparatus; measured kappa is a floor attenuated by faithful-class label noise.',
      status: 'building',
      requires: ['gated-rephrase'],
      tier: 4,
      unlockGate: 'On a FRESH frozen drift/faithful corpus never consulted by any protocol choice, source-direct adjudication (full rewrite compared against the full source passage) reaches kappa >= 0.8 with faithful-pass rate in [0.6, 0.95]. Label provenance unchanged: labels frozen and committed before scoring, authored blind to the judge. Next iteration (stated per the middle-branch rule after the v3 run, 2026-08-06): the commitment-differ improved the corpus (kappa 0.60 -> 0.667) but under-detects rewrite-side ADDITIONS (an added qualifier that narrows scope), sentence-level hedge-force shifts (a hedged claim re-asserted flat before the hedge appears), and template errors replicated across one passage\'s faithful variants. v4 upgrades the differ for those three classes AND pre-registers blind operator adjudication of judge-label disagreements as label authority: the operator sees source + rewrite only - never the judge verdict, never the frozen label - and his keep/drop verdicts resolve contested items BEFORE kappa is computed (standard adjudicated-disagreement evaluation; breaks the label-noise ceiling without letting the instrument grade itself). Gate design unchanged; v2 and v3 are both spent.',
      falsifier: 'FIRED 2026-08-06 (original operationalization): no adjudication rubric separated strictness from accuracy on the frozen 40-item corpus - strict kappa -0.05 (rejects 95% of everything), lenient kappa 0.15 (passes everything); pre-registered falsifier criterion (best kappa < 0.5) met. But the fired falsifier\'s own conclusion ("hot-running is the price of the constraint") was then contradicted by the 2x2 diagnostic: reference lossiness and channel lossiness are complementary bottlenecks - fixing either alone leaves kappa near 0, fixing both (source-direct) recovers kappa 0.75 [0.55, 0.95] exploratory. Live falsifier for the rebuild, NOT fired by the 2026-08-06 confirmatory run (kappa 0.60 >= 0.5): a confirmatory run below kappa 0.5 means the diagnostic was corpus-fit noise and the gate design must be rethought from scratch. It stayed un-fired through the v3 run as well (kappa 0.667 >= 0.5) and stays live for v4.',
      evidence: ['bench/results/gate-calibration.json', 'bench/results/gate-diagnostic.json', 'bench/results/gate-confirmatory.json', 'bench/drift-pairs.json (frozen labels)', 'bench/drift-pairs-v2.json (frozen labels, spent 2026-08-06)', 'bench/results/gate-confirmatory-v3.json', 'bench/drift-pairs-v3.json (frozen labels, spent 2026-08-06)', 'bench/results/tournament.json#gate'],
    },
    // ---- Tier 4-5: cross-domain portability, the goal line ----
    {
      id: 'concept-manifold',
      title: 'Concept manifold',
      summary: 'Concepts as regions in embedding space rather than word lists: map which concepts the audience already owns under OTHER words, so the rewrite reuses their concept inventory instead of teaching.',
      status: 'measured',
      requires: ['collision-geometry', 'audience-model'],
      tier: 3,
      unlockGate: 'MET 2026-08-06 as pre-registered: cosine-threshold equivalence calls reached 0.825 leave-one-block-out accuracy (bootstrap CI [0.738, 0.900] - the interval straddles the 0.8 bar; the pre-registered criterion was the point estimate, and the straddle is recorded rather than hidden) on 80 labeled pairs (48 cross-register equivalents, 32 adjacent hard negatives), AUC 0.869. Thresholds chosen leave-one-block-out, never on the evaluated block. Label provenance held: pairs frozen + committed before scoring, adversarial referees, geometry-blind.',
      falsifier: 'Concept regions do not transfer: the manifold "equivalents" are surface synonymy, and rewrites using them fail the fidelity gate more often than lexicon-only rewrites. NOT yet exercised - this is a rewrite-level test the 2026-08-06 bench does not cover, and it stays live.',
      evidence: ['src/manifold/manifold.ts', 'README.md#conceptual-manifold', 'bench/results/concept-equivalence.json', 'bench/term-pairs.json (frozen labels)'],
    },
    {
      id: 'diagram-treatment',
      title: 'Diagram treatment',
      summary: 'A figure as a routable treatment, not a styling choice. The audience schema has declared `hover-viz` and `mid-prose-viz` since v0.1 and nothing could ever route to them; the manifold supplies the trigger the lexical layer cannot, because above the foreign-concept residual there is no owned concept to substitute TOWARD, leaving introduce-then-use as the only move and it spends inline budget in a fold that is usually already over cap. A figure is the one treatment with the opposite cost sign: it absorbs several novel terms and numbers into a single glance. Routing is deterministic (residual + declared channel + load-bearingness); the figure SHAPE is picked by the producer from a closed seven-kind menu, because residual geometry measures distance and distance carries no information about shape.',
      status: 'shipped',
      requires: ['plan-routing', 'concept-manifold'],
      tier: 4,
      unlockGate: 'On a frozen corpus of >= 10 passages rewritten for figure-channel audiences, the figure arm must beat its prose-only twin at the SAME lambda on BOTH: (a) blind pairwise judged legibility, both orders, BT ability CI excluding zero, and (b) mean overloaded folds per document. Judged fidelity must not be worse beyond CI overlap. Both conditions are required and (b) alone is explicitly insufficient - see the falsifier for why.',
      falsifier: 'Three live kill conditions, none yet exercised. (1) The layer is decoration: the figure arm ties or loses judged legibility AND does not reduce overloaded folds. (2) THE CIRCULARITY KILL, and the likeliest of the three: fold credit is an accounting rule this node introduced - diagrams absorb quanta because `folds/quanta.ts` was written to let them - so an improvement in overloaded-fold count is definitionally available and proves nothing on its own. If (b) improves while judged legibility does not move, the credit is measuring its own definition and the node fails regardless of how good the fold numbers look. (3) Figures drift where prose does not: if figure-bearing rewrites fail the fidelity gate at a higher rate than prose-only rewrites, the figure channel is a drift vector - a picture invents a threshold value or a causal arrow the source never asserted, and it does so more confidently than a sentence would. The rule that a figure is held to the prose fidelity standard is instruction text today, which is not enforcement.',
      evidence: [
        'src/channels/routing.ts (routeConcept, FIGURE_KINDS, the load-bearing hover exclusion)',
        'src/folds/quanta.ts (diagram credit, per-fold absorption scope)',
        'src/rephrase/rephrase.ts (figure specs, not markup; separate schema preserves prior request shapes)',
        'test/diagram.test.ts (23 tests, incl. the byte-identical pre-diagram prompt guard)',
        'bench/run-diagram-ablation.ts (written, NOT RUN - no results file, hence status shipped rather than measured)',
      ],
    },
    {
      id: 'portability-index',
      title: 'Portability index',
      summary: 'The thesis, made measurable: for a (concept, register-pair), score concept-level closeness against word-level distance. High concept match + high word distance = portable concept trapped behind vocabulary - exactly where translation pays.',
      status: 'planned',
      requires: ['concept-manifold', 'boundary-mapping'],
      tier: 5,
      unlockGate: 'Index separates labeled portable from non-portable concept pairs at AUC >= 0.8 with a bootstrap CI excluding 0.5. Label provenance rule: labels frozen and committed BEFORE any geometry scores are computed, sourced from external domain glossaries or a cross-provider adversarial battery with reported agreement - never authored with reference to residual scores. A gate passed on self-authored, geometry-aware labels is not passed.',
      falsifier: 'The index cannot separate the labeled classes - then "concepts port, words don\'t" is unfalsifiable as operationalized and the operationalization (not the program) must be rebuilt before anything downstream proceeds.',
      evidence: ['README.md#collisions-are-untrue-analogies (the residual algebra this builds on)'],
    },
    {
      id: 'two-way-bridge',
      title: 'Two-way bridge',
      summary: 'Bidirectional rewrite A <-> B with round-trip verification: translate into the other register, translate back, gate on takeaway survival both ways. Communication, not broadcast.',
      status: 'planned',
      requires: ['frontier-control', 'gate-tuning'],
      tier: 5,
      unlockGate: 'Round-trip fidelity gate pass rate >= one-way pass rate minus 10 points on the bench corpus (the return trip costs little once the outbound trip is honest).',
      falsifier: 'Round trips compound drift: A->B->A systematically loses hedges/quantities even when each leg passes its gate - the gate measures legs, not journeys, and needs an end-to-end criterion.',
      evidence: [],
    },
    {
      id: 'minimal-loss-frontier',
      title: 'Minimal-loss frontier',
      summary: 'The terminal capability: for any source, audience pair, and task, sit ON the measured Pareto frontier of semantic loss vs legibility - no rewrite exists that moves less AND lands better.',
      status: 'planned',
      requires: ['frontier-control', 'portability-index', 'residual-lexicon', 'two-way-bridge'],
      tier: 6,
      unlockGate: 'The terminal sweep must exercise its whole dependency closure, not re-run the fixed bench: >= 4 register pairs SELECTED by portability-index scores (high concept-match, high word-distance), executed via residual-lexicon lookups, run in BOTH directions per pair (two-way-bridge), and in each pair-direction a chosen operating point is undominated - no baseline beats it on both semantic loss and judged legibility simultaneously.',
      falsifier: 'A baseline dominates some operating point on both dimensions in any pair-direction - the "frontier" has an interior point and the dial is mis-calibrated (or the trade does not exist at this granularity). Also killed if the gate is only passable on hand-picked pairs: the pair-selection must come from the index, not the author.',
      evidence: ['bench/run-frontier.ts'],
    },
  ],
})
