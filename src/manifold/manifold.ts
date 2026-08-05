/**
 * Conceptual-manifold residuals: the embedding-space counterpart of the
 * lexical Zipf residual.
 *
 * The audience's conceptual manifold is approximated by the point cloud of
 * concepts it already owns (its known-concept list plus native-vocabulary
 * tiers). A document concept's residual is its distance to that cloud:
 * concepts far from every audience point are conceptually foreign (they
 * need introduce-then-use or an analogy bridge), while concepts near an
 * audience point can be SUBSTITUTED toward it - the nearest audience
 * concept IS the translation candidate ("distributional shift" lands
 * nearest "the customer mix changes" in a PE partner's cloud).
 *
 * The weighted residual over all document concepts is the quantity a
 * rewrite is trying to drive down: rephrasing that moves the document onto
 * concepts the audience already owns eliminates residual mass instead of
 * redistributing it.
 */

import type { AudienceModel } from '../audience/schema.js'
import type { Embedder } from './../embeddings/embedder.js'
import { cosineSimilarity } from './../embeddings/embedder.js'

export type ConceptMapping = {
  readonly concept: string
  /** Nearest concept the audience already owns. */
  readonly nearestAudienceConcept: string
  readonly similarity: number
  /** 1 - similarity to the nearest audience concept. */
  readonly residual: number
  readonly weight: number
}

export type ManifoldReport = {
  readonly mappings: readonly ConceptMapping[]
  /** Weight-normalized residual mass in [0, 1]; lower = more legible. */
  readonly weightedResidual: number
  readonly audienceConceptCount: number
}

/** The audience's concept cloud: known concepts + native vocabulary tiers. */
export const audienceConceptCloud = (audience: AudienceModel): readonly string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of [...audience.knownConcepts, ...audience.nativeTiers.flatMap((t) => t.terms)]) {
    const key = c.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(c)
  }
  return out
}

/**
 * Maps each document concept onto the audience manifold. `weights` default
 * to 1 per concept; pass occurrence counts or load-bearing multipliers to
 * make the residual mass mirror the document's emphasis.
 */
export const conceptManifoldReport = async (
  embedder: Embedder,
  documentConcepts: readonly string[],
  audience: AudienceModel,
  opts: { readonly weights?: readonly number[] } = {},
): Promise<ManifoldReport> => {
  const cloud = audienceConceptCloud(audience)
  if (cloud.length === 0) throw new Error(`audience ${audience.id} has no known concepts or native tiers`)
  if (documentConcepts.length === 0) {
    return { mappings: [], weightedResidual: 0, audienceConceptCount: cloud.length }
  }
  const weights = opts.weights ?? documentConcepts.map(() => 1)
  if (weights.length !== documentConcepts.length) {
    throw new Error('weights must align 1:1 with documentConcepts')
  }

  const vectors = await embedder.embed([...documentConcepts, ...cloud])
  const docVecs = vectors.slice(0, documentConcepts.length)
  const cloudVecs = vectors.slice(documentConcepts.length)

  const mappings: ConceptMapping[] = documentConcepts.map((concept, i) => {
    let bestSim = -Infinity
    let bestIdx = 0
    for (let j = 0; j < cloudVecs.length; j++) {
      const sim = cosineSimilarity(docVecs[i] as number[], cloudVecs[j] as number[])
      if (sim > bestSim) {
        bestSim = sim
        bestIdx = j
      }
    }
    return {
      concept,
      nearestAudienceConcept: cloud[bestIdx] as string,
      similarity: bestSim,
      residual: 1 - bestSim,
      weight: weights[i] as number,
    }
  })

  const totalWeight = mappings.reduce((a, m) => a + m.weight, 0)
  const weightedResidual =
    totalWeight === 0 ? 0 : mappings.reduce((a, m) => a + m.weight * m.residual, 0) / totalWeight

  return { mappings, weightedResidual, audienceConceptCount: cloud.length }
}

/**
 * Renders the manifold mappings as treatment-plan lines for the rephrase
 * prompt: high-residual concepts get flagged as needing introduction,
 * low-residual ones get their nearest audience concept as the sanctioned
 * substitution target.
 */
export const manifoldPlanLines = (
  report: ManifoldReport,
  opts: { readonly foreignAbove?: number } = {},
): readonly string[] => {
  const foreignAbove = opts.foreignAbove ?? 0.6
  return report.mappings.map((m) =>
    m.residual > foreignAbove
      ? `- concept "${m.concept}" is foreign to this audience (residual ${m.residual.toFixed(2)}); introduce it via its nearest owned concept "${m.nearestAudienceConcept}" before relying on it`
      : `- concept "${m.concept}" maps onto owned concept "${m.nearestAudienceConcept}" (residual ${m.residual.toFixed(2)}); prefer phrasing anchored there`,
  )
}
