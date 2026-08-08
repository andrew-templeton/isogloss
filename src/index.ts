/**
 * isogloss - audience-legibility engine.
 *
 * An isogloss is the boundary line between two regions that differ in a
 * linguistic feature. This library measures the distance between a
 * document's linguistic distribution and a target audience's, plans the
 * lowest-energy rewrite that closes it, and verifies (blinded, cross-
 * provider) that the intended takeaway survived the move.
 *
 * Browser-safe: everything exported here is pure computation. Node-only
 * helpers (baseline download/caching) live in `isogloss/node`.
 */

export { tokenize, bigrams, normalForms, type TokenSpan } from './distribution/tokenize.js'
export {
  emptyTable,
  fromCounts,
  fromText,
  unionTables,
  probabilityOf,
  zipfOf,
  zipfOfMax,
  percentileRanks,
  type FrequencyTable,
} from './distribution/frequency.js'
export {
  standingOf,
  defaultThresholds,
  type TermStanding,
  type TermFinding,
  type CollisionSense,
  type StandingThresholds,
} from './distribution/residual.js'
export {
  AudienceModelSchema,
  ChannelSchema,
  NativeTierSchema,
  CollisionTermSchema,
  parseAudienceModel,
  nativeTermSet,
  collisionMap,
  type AudienceModel,
  type Channel,
  type NativeTier,
  type CollisionTerm,
} from './audience/schema.js'
export { composeLexicons, mergeAudiences } from './audience/compose.js'
export {
  routeTerm,
  routeConcept,
  isDiagramTreatment,
  FIGURE_KINDS,
  DEFAULT_FOREIGN_ABOVE,
  type Treatment,
  type RoutedTerm,
  type FigureKind,
  type ConceptStanding,
  type ConceptFinding,
  type RoutedConcept,
} from './channels/routing.js'
export { foldReport, type Fold, type DiagramPlacement } from './folds/quanta.js'
export { buildPlan, type RewritePlan, type PlannedTerm } from './plan/plan.js'
export {
  frontierPolicy,
  resolveFrontier,
  frontierPresets,
  type FrontierPoint,
  type FrontierPreset,
  type FrontierPolicy,
  type MovementBias,
} from './frontier/frontier.js'
export {
  generateStructured,
  openAiLlm,
  anthropicLlm,
  zodToStrictJsonSchema,
  usageLedger,
  type JsonLlm,
  type LlmRequest,
  type LlmUsage,
} from './llm/adapter.js'
export {
  openAiEmbedder,
  cosineSimilarity,
  cosineDistance,
  type Embedder,
} from './embeddings/embedder.js'
export {
  registerProbes,
  sweepCollisions,
  mapAcrossBoundary,
  defaultAnchors,
  type RegisterPair,
  type ProbeStyle,
  type CollisionScore,
  type CollisionSweep,
  type BoundaryMapping,
} from './embeddings/collision.js'
export { semanticLoss, type SemanticLoss } from './verify/semantic.js'
export {
  audienceConceptCloud,
  conceptManifoldReport,
  manifoldPlanLines,
  conceptFindings,
  diagramConcepts,
  type ConceptMapping,
  type ManifoldReport,
} from './manifold/manifold.js'
export {
  buildDirectPrompt,
  directRephrase,
  audienceInAFewWords,
  DirectResultSchema,
  type DirectMode,
  type DirectResult,
} from './baselines/direct.js'
export {
  tableFromCorpus,
  distinctiveTerms,
  audienceFromCorpus,
  type DistinctiveTerm,
} from './audience/fromCorpus.js'
export {
  fitBradleyTerry,
  bootstrapAbilities,
  type PairwiseOutcome,
  type BtFit,
} from './eval/bt.js'
export {
  extractConcepts,
  extractTakeaway,
  ExtractedConceptSchema,
  TakeawaySchema,
  type ExtractedConcept,
  type Takeaway,
} from './concepts/extract.js'
export {
  buildRephrasePrompt,
  rephrase,
  scanBanned,
  scanFrozen,
  diagramPlacements,
  RephraseResultSchema,
  RephraseWithDiagramsSchema,
  DiagramSpecSchema,
  type RephraseResult,
  type DiagramSpec,
} from './rephrase/rephrase.js'
export {
  judgeOnce,
  retellOnce,
  adjudicateRetell,
  adjudicateAgainstSource,
  verifyEquivalence,
  ADJUDICATION_RUBRICS,
  SOURCE_DIRECT_RUBRIC,
  type GateStrictness,
  type JudgeVerdict,
  type EquivalenceResult,
} from './verify/equivalence.js'
export { legibilityDelta, type LegibilityDelta, type PlanDigest } from './verify/legibility.js'
