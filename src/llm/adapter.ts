/**
 * Provider-agnostic structured-output LLM adapter.
 *
 * Every LLM call in isogloss returns JSON validated against a Zod schema,
 * using the provider's native structured-output feature (never freeform
 * parsing). Parse failure is a retryable error, not a crash.
 *
 * Model ids are caller-supplied configuration: this library hard-codes no
 * model names, because any name written here would be stale before long.
 */

import { z } from 'zod'

export type LlmRequest = {
  readonly system: string
  readonly user: string
  readonly schemaName: string
  readonly jsonSchema: Record<string, unknown>
}

/** Raw provider call: returns the JSON text the model produced. */
export type JsonLlm = {
  readonly id: string
  readonly provider: 'openai' | 'anthropic'
  readonly call: (req: LlmRequest) => Promise<string>
}

/** Deeply closes a JSON schema for strict structured-output modes. */
const strictify = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(strictify)
  if (typeof node !== 'object' || node === null) return node
  const obj = Object.fromEntries(
    Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, strictify(v)]),
  )
  if (obj['type'] === 'object' && typeof obj['properties'] === 'object' && obj['properties'] !== null) {
    obj['additionalProperties'] = false
    obj['required'] = Object.keys(obj['properties'] as Record<string, unknown>)
  }
  return obj
}

export const zodToStrictJsonSchema = (schema: z.ZodType): Record<string, unknown> =>
  strictify(z.toJSONSchema(schema)) as Record<string, unknown>

/**
 * Validated structured generation with one schema-feedback retry.
 * Generous output bounds are the caller's job on the schema side; this
 * wrapper never truncates.
 */
export const generateStructured = async <T>(
  llm: JsonLlm,
  args: { readonly system: string; readonly user: string; readonly schema: z.ZodType<T>; readonly schemaName?: string },
): Promise<T> => {
  const jsonSchema = zodToStrictJsonSchema(args.schema)
  const schemaName = args.schemaName ?? 'response'
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = attempt === 0 ? args.user : `${args.user}\n\nYour previous response failed validation: ${lastError}\nReturn corrected JSON.`
    const text = await llm.call({ system: args.system, user, schemaName, jsonSchema })
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (e) {
      lastError = `invalid JSON: ${e instanceof Error ? e.message : String(e)}`
      continue
    }
    const parsed = args.schema.safeParse(raw)
    if (parsed.success) return parsed.data
    lastError = parsed.error.message
  }
  throw new Error(`structured generation failed for ${schemaName} on ${llm.id}: ${lastError}`)
}

const OPENAI_MAX_OUTPUT_TOKENS = 16384
const ANTHROPIC_MAX_TOKENS = 32768

export const openAiLlm = (opts: {
  readonly apiKey: string
  readonly model: string
  readonly effort?: 'low' | 'medium' | 'high'
  readonly baseUrl?: string
}): JsonLlm => ({
  id: `openai:${opts.model}`,
  provider: 'openai',
  call: async (req) => {
    const res = await fetch(`${opts.baseUrl ?? 'https://api.openai.com/v1'}/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        input: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        reasoning: { effort: opts.effort ?? 'low' },
        max_output_tokens: OPENAI_MAX_OUTPUT_TOKENS,
        text: {
          format: {
            type: 'json_schema',
            name: req.schemaName,
            schema: req.jsonSchema,
            strict: true,
          },
        },
      }),
    })
    if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`)
    const body = (await res.json()) as {
      output?: { type: string; content?: { type: string; text?: string }[] }[]
    }
    for (const item of body.output ?? []) {
      if (item.type !== 'message') continue
      for (const part of item.content ?? []) {
        if (typeof part.text === 'string') return part.text
      }
    }
    throw new Error('openai response contained no message text')
  },
})

export const anthropicLlm = (opts: {
  readonly apiKey: string
  readonly model: string
  readonly baseUrl?: string
}): JsonLlm => ({
  id: `anthropic:${opts.model}`,
  provider: 'anthropic',
  call: async (req) => {
    const res = await fetch(`${opts.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: req.system,
        messages: [{ role: 'user', content: req.user }],
        output_config: { format: { type: 'json_schema', schema: req.jsonSchema } },
      }),
    })
    if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`)
    const body = (await res.json()) as { content?: { type: string; text?: string }[] }
    for (const part of body.content ?? []) {
      if (typeof part.text === 'string') return part.text
    }
    throw new Error('anthropic response contained no text content')
  },
})
