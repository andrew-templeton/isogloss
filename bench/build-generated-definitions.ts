#!/usr/bin/env npx tsx
/**
 * Generate the definition pivot the way production would have to generate it.
 *
 * The v0.5 `definitionQuery` arm used the corpus's own `concept` field, written
 * by an author who had both terms in front of them. That is an upper bound on
 * the pivot, not the pivot: in use, the source term arrives alone and whatever
 * stands in for the concept has to be produced from it, with the target term
 * unknown by construction.
 *
 * So each call here sees exactly:
 *
 *   - the source register       ("a professional poker player")
 *   - the source term           ("drawing dead")
 *
 * and nothing else. Not termB, not the corpus's oracle `concept`, not the
 * candidate list, not the other pairs, not the block. One term per call, so
 * nothing leaks between pairs through a shared context either.
 *
 * The instruction to avoid the term's own content words is a real design choice
 * with a cost, stated rather than buried: a dictionary definition does not use
 * its headword, and a pivot that echoes the source term is just the source term
 * with extra tokens, which would test nothing. The cost is that it removes the
 * pivot's easiest route to a match whenever the two registers DO share a word -
 * which is the arm of the interaction the trial expects to lose on, so this
 * choice makes the pre-registered hypothesis harder to confirm, not easier.
 *
 *   ISOGLOSS_AUTHOR=anthropic:<model> ANTHROPIC_API_KEY=... \
 *     npx tsx bench/build-generated-definitions.ts
 *
 * Writes bench/definitions-v2.json. Committed BEFORE any embedding runs.
 */

import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import { anthropicLlm, generateStructured, openAiLlm, usageLedger, type JsonLlm } from '../src/index.js'

type Pair = { concept: string; termA: string; termB: string }
type Block = { id: string; registerA: string; registerB: string; pairs: Pair[] }

const DefinitionSchema = z.object({
  definition: z
    .string()
    .max(4000)
    .describe(
      'The concept stated as a dictionary or textbook would state it: what the thing is, what makes it that thing, and the conditions under which it applies. Plain language any educated reader could follow. Do not name the profession, do not reuse the term\'s own content words, and do not hedge about what the term might mean.',
    ),
})

const SYSTEM = `You write the definition half of a dictionary entry.

You are given one piece of in-group vocabulary and the profession that says it. Write what it means, in language that belongs to no profession in particular.

Rules:
- Say what the thing IS. A reader who has never heard the term should be able to recognise an instance of it from your definition alone.
- Use none of the term's own content words, and no word built from the same root. A definition that repeats its headword defines nothing.
- Name no profession, field, industry or tool.
- State it flatly. No "refers to", no "in this context", no hedging about alternative senses - pick the sense this profession means and define that.
- One to three sentences.

Write nothing outside the requested JSON.`

const llmFor = (spec: string, onUsage: (u: { inputTokens: number; outputTokens: number }) => void): JsonLlm => {
  const [provider, ...rest] = spec.split(':')
  const model = rest.join(':')
  if (provider === 'anthropic') {
    const apiKey = process.env['ANTHROPIC_API_KEY']
    if (apiKey === undefined) throw new Error('ANTHROPIC_API_KEY not set')
    return anthropicLlm({ apiKey, model, onUsage })
  }
  if (provider === 'openai') {
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined) throw new Error('OPENAI_API_KEY not set')
    return openAiLlm({ apiKey, model, effort: 'high', onUsage })
  }
  throw new Error(`unsupported author provider "${provider}"`)
}

const main = async (): Promise<void> => {
  const authorSpec = process.env['ISOGLOSS_AUTHOR']
  if (authorSpec === undefined) throw new Error('set ISOGLOSS_AUTHOR=anthropic:<model>')
  const ledger = usageLedger()
  const llm = llmFor(authorSpec, ledger.onUsage)

  const corpus = JSON.parse(await readFile(new URL('./term-pairs-v2.json', import.meta.url), 'utf8')) as {
    blocks: Block[]
  }

  const entries: { blockId: string; termA: string; definition: string }[] = []
  for (const block of corpus.blocks) {
    for (const pair of block.pairs) {
      const { definition } = await generateStructured(llm, {
        system: SYSTEM,
        schemaName: 'definition',
        schema: DefinitionSchema,
        // The entire user turn. Everything the model could use to guess the
        // target is absent from it.
        user: `Said by: ${block.registerA}\nTerm: ${pair.termA}`,
      })
      entries.push({ blockId: block.id, termA: pair.termA, definition })
      process.stderr.write(`[${block.id}] ${pair.termA} -> ${definition.slice(0, 72)}...\n`)
    }
  }

  const out = {
    design:
      'one call per source term; the call sees only the source register and the source term. termB, the corpus concept field, the candidate list and the other pairs are all absent from the prompt. Definitions must not reuse the term\'s own content words.',
    generatedBy: llm.id,
    usage: { ...ledger.total(), calls: ledger.calls() },
    definitions: entries,
  }
  await writeFile(new URL('./definitions-v2.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`)
  process.stderr.write(`wrote definitions-v2.json: ${entries.length} definitions, ${ledger.calls()} calls\n`)
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`)
  process.exit(1)
})
