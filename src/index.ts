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
export { routeTerm, type Treatment, type RoutedTerm } from './channels/routing.js'
export { foldReport, type Fold } from './folds/quanta.js'
export { buildPlan, type RewritePlan, type PlannedTerm } from './plan/plan.js'
export {
  generateStructured,
  openAiLlm,
  anthropicLlm,
  zodToStrictJsonSchema,
  type JsonLlm,
  type LlmRequest,
} from './llm/adapter.js'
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
  RephraseResultSchema,
  type RephraseResult,
} from './rephrase/rephrase.js'
export {
  judgeOnce,
  verifyEquivalence,
  type JudgeVerdict,
  type EquivalenceResult,
} from './verify/equivalence.js'
export { legibilityDelta, type LegibilityDelta, type PlanDigest } from './verify/legibility.js'
