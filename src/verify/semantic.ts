/**
 * Embedding-space semantic loss.
 *
 * The objective of a shift is MINIMAL SEMANTIC LOSS WITH MAXIMAL
 * LEGIBILITY: the rewrite should move the document's lexical and
 * conceptual distributions onto the audience's manifold while leaving its
 * position in meaning space fixed. The judge gate (verify/equivalence) is
 * the authoritative fidelity check on the TAKEAWAY; this metric is the
 * cheap continuous complement over the WHOLE document - useful for ranking
 * candidate rewrites and catching drift the takeaway question is too
 * coarse to see.
 */

import type { Embedder } from '../embeddings/embedder.js'
import { cosineDistance } from '../embeddings/embedder.js'

export type SemanticLoss = {
  /** Cosine distance between source and rewrite document embeddings. */
  readonly loss: number
}

export const semanticLoss = async (
  embedder: Embedder,
  source: string,
  rewrite: string,
): Promise<SemanticLoss> => {
  const [a, b] = await embedder.embed([source, rewrite])
  return { loss: cosineDistance(a as number[], b as number[]) }
}
