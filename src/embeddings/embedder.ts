/**
 * Dense-embedding adapter. Same policy as the LLM adapter: model ids are
 * caller-supplied configuration, never hard-coded here.
 */

import { postJsonWithRetry, type LlmUsage } from '../llm/adapter.js'

export type Embedder = {
  readonly id: string
  readonly provider: 'openai'
  /** Embeds a batch of texts; returns one vector per input, same order. */
  readonly embed: (texts: readonly string[]) => Promise<number[][]>
}

export const openAiEmbedder = (opts: {
  readonly apiKey: string
  readonly model: string
  readonly baseUrl?: string
  readonly onUsage?: (u: LlmUsage) => void
}): Embedder => ({
  id: `openai:${opts.model}`,
  provider: 'openai',
  embed: async (texts) => {
    if (texts.length === 0) return []
    const res = await postJsonWithRetry(`${opts.baseUrl ?? 'https://api.openai.com/v1'}/embeddings`, {
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({ model: opts.model, input: texts }),
    }, 'openai embeddings')
    const body = (await res.json()) as {
      data?: { index: number; embedding: number[] }[]
      usage?: { prompt_tokens?: number; total_tokens?: number }
    }
    opts.onUsage?.({
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: 0,
    })
    const rows = body.data ?? []
    if (rows.length !== texts.length) {
      throw new Error(`openai embeddings returned ${rows.length} vectors for ${texts.length} inputs`)
    }
    const out: number[][] = new Array<number[]>(texts.length)
    for (const row of rows) out[row.index] = row.embedding
    return out
  },
})

export const cosineSimilarity = (a: readonly number[], b: readonly number[]): number => {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`cosine: dimension mismatch (${a.length} vs ${b.length})`)
  }
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number
    const y = b[i] as number
    dot += x * y
    na += x * x
    nb += y * y
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom === 0 ? 0 : dot / denom
}

export const cosineDistance = (a: readonly number[], b: readonly number[]): number =>
  1 - cosineSimilarity(a, b)
