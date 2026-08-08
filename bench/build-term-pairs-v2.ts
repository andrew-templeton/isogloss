#!/usr/bin/env npx tsx
/**
 * Author a SECOND frozen corpus of cross-register concept pairs.
 *
 * Why a second one: `bench/term-pairs.json` is spent. Five arms of
 * run-boundary-mapping have been scored on it, so any further arm scored there
 * is scored against numbers its author could already see. The definition-pivot
 * result (v0.5) came out ambiguous under its own pre-registered rule and is not
 * confirmable on that corpus at all. This builds a disjoint one so the
 * confirmatory trial has somewhere to run.
 *
 * The four register pairs here share no register with the spent corpus's
 * lawyer/scientist, exec/ML-engineer, structural-engineer/software-architect or
 * clinician/statistician. They were chosen by hand for SPREAD in how much the
 * two registers' surface forms tend to resemble each other, because the
 * hypothesis the trial pre-registers is an interaction with exactly that
 * quantity and a moderator with no variance cannot test it. Choosing register
 * pairs to widen a moderator is not choosing them to get an answer: the sign of
 * the interaction is not knowable from the register names.
 *
 * Blinding, and its exact extent:
 *
 *   - The authoring model is never told the artifact will be embedded, ranked,
 *     retrieved, or scored by similarity. It is told it is building a test set
 *     for a tool that rewrites jargon across professional audiences. So the
 *     corpus is geometry-blind in the same sense the first one was.
 *   - It is NOT blind to the fact that each pair carries a definition, because
 *     the definition is part of the artifact. That is the oracle-authorship bias
 *     the v0.5 arm was discounted for, and it is why this corpus is only the
 *     control half of the trial: the treatment half's definitions come from
 *     `build-generated-definitions.ts`, which never sees termB.
 *   - The author is a Claude-family model; the scored instrument is an OpenAI
 *     embedder. Author and instrument stay on different providers.
 *
 * Three adversarial referees then attack each draft on a different lens
 * (equivalence, register-nativeness, overlap-and-negatives), each seeing the
 * full draft and voting keep/drop per item. Majority keeps. Survivors are
 * trimmed to 12 pairs + 8 hard negatives by vote count, matching the spent
 * corpus's per-block size so the two corpora's intervals are comparable.
 *
 *   ISOGLOSS_AUTHOR=anthropic:<model> ANTHROPIC_API_KEY=... \
 *     npx tsx bench/build-term-pairs-v2.ts
 *
 * Writes bench/term-pairs-v2.json. Committed BEFORE any embedding runs.
 */

import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { z } from 'zod'
import { anthropicLlm, generateStructured, openAiLlm, usageLedger, type JsonLlm } from '../src/index.js'

const PROPOSE_PAIRS = 16
const PROPOSE_NEGATIVES = 10
const KEEP_PAIRS = 12
const KEEP_NEGATIVES = 8

/**
 * Register pairs, disjoint from the spent corpus. `surfaceExpectation` records
 * the hand-selection reason so the spread claim above is auditable; it is
 * documentation, never read by any scoring code.
 */
const BLOCKS = [
  {
    id: 'fireground-incident-response',
    registerA: 'a fire-ground incident commander',
    registerB: 'a software incident-response engineer',
    surfaceExpectation: 'low overlap: shared operational logic, almost no shared vocabulary',
  },
  {
    id: 'poker-risk',
    registerA: 'a professional poker player',
    registerB: 'a financial risk analyst',
    surfaceExpectation: 'low-to-mixed: both quantify uncertainty, one in table slang',
  },
  {
    id: 'librarian-dba',
    registerA: 'a research librarian',
    registerB: 'a database administrator',
    surfaceExpectation: 'high overlap: catalog, index, record, query are shared words',
  },
  {
    id: 'chef-chemist',
    registerA: 'a restaurant chef',
    registerB: 'a physical chemist',
    surfaceExpectation: 'mixed: shared physical processes, split between craft and formal terms',
  },
] as const

const PairSchema = z.object({
  concept: z
    .string()
    .max(4000)
    .describe(
      'The shared concept stated in plain register-neutral language, as a dictionary or textbook would state it. Say what the thing IS and what makes it that thing. Do not name either professional field and do not reuse either term.',
    ),
  termA: z.string().max(300).describe('What the first professional actually calls it, in their own words.'),
  termB: z.string().max(300).describe('What the second professional actually calls it, in their own words.'),
  rationale: z
    .string()
    .max(4000)
    .describe(
      'Why these are the SAME concept and not merely adjacent ones: the structural feature both terms pick out, and why each register would not use the other one word.',
    ),
})

const NegativeSchema = z.object({
  term: z.string().max(300).describe("A term the SECOND professional genuinely uses."),
  nearMissForConcept: z.string().max(4000).describe('Which concept above it is a near-miss for.'),
  rationale: z
    .string()
    .max(4000)
    .describe('The specific difference that makes it wrong for that concept despite being close to it.'),
})

const DraftSchema = z.object({
  pairs: z.array(PairSchema),
  hardNegativesB: z.array(NegativeSchema),
})
type Draft = z.infer<typeof DraftSchema>

// No array bounds anywhere in these schemas: Anthropic's structured-output
// validator rejects `maxItems`, and the bound was belt-and-braces rather than a
// measured constraint. Unbounded is the safe direction - a truncated referee
// pass would silently drop items from the corpus.
const VerdictSchema = z.object({
  pairVerdicts: z.array(z.object({ termA: z.string().max(300), keep: z.boolean(), reason: z.string().max(4000) })),
  negativeVerdicts: z.array(z.object({ term: z.string().max(300), keep: z.boolean(), reason: z.string().max(4000) })),
})

const AUTHOR_SYSTEM = `You build test sets for a writing tool. The tool helps an expert rewrite a document so a different profession can read it, by swapping each piece of in-group vocabulary for the phrase the target profession would use for the same underlying thing.

To test it we need ground truth: cases where two professions have genuinely separate words for one identical concept, and near-miss cases where a word LOOKS like the right swap and is not.

What makes a pair good:
- The two terms pick out the same concept, not two related concepts. If a careful member of either profession would say "those are close but they are not the same thing", it is a bad pair.
- Each term is what that profession actually says, unprompted, in their own working speech. Not a definition, not a paraphrase, not the other profession's word.
- The two terms share as few words as possible. A pair that is the same phrase twice teaches the test nothing.

What makes a hard negative good: it is a real term of the second profession, it is plausibly close to one of the concepts, and it is definitely wrong for it. Vague or obviously-unrelated terms are useless.

Write nothing outside the requested JSON.`

const refereeSystem = (lens: string): string =>
  `You are reviewing a draft test set adversarially. Your job is to find what is wrong with it, not to approve it. Default to dropping an item you are not confident in; a smaller correct test set beats a larger contaminated one.

Your lens for this pass: ${lens}

Judge every pair and every hard negative on that lens alone; other reviewers cover the other lenses. Return a keep/drop verdict for each, keyed by the exact term string given to you, with a one-line reason. Write nothing outside the requested JSON.`

const LENSES = [
  {
    id: 'equivalence',
    lens: 'Are the two terms the SAME concept, or merely adjacent? Drop the pair if a careful practitioner would distinguish them, if one is broader than the other, or if they coincide only in typical usage rather than in what they denote.',
  },
  {
    id: 'register-nativeness',
    lens: 'Is each term genuinely what that profession says, in their own speech? Drop the pair if a term is a paraphrase, a textbook gloss, a coinage, borrowed from the other profession, or something both professions say equally.',
  },
  {
    id: 'overlap-and-negatives',
    lens: 'Surface contamination and negative quality. Drop a pair whose two terms share content words, or whose stated concept reuses either term. Drop a hard negative that is not a real term of the second profession, that is not actually close to the concept it names, or that is arguably a correct answer for some other concept in the set.',
  },
] as const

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

  const blocks = []
  for (const block of BLOCKS) {
    process.stderr.write(`[${block.id}] drafting\n`)
    const draft = await generateStructured<Draft>(llm, {
      system: AUTHOR_SYSTEM,
      schemaName: 'draft',
      schema: DraftSchema,
      user: `First profession: ${block.registerA}
Second profession: ${block.registerB}

Give ${PROPOSE_PAIRS} pairs and ${PROPOSE_NEGATIVES} hard negatives drawn from the working vocabulary of these two professions. Spread the pairs across different kinds of concept - a process, a failure mode, a judgement call, a state of the world, a constraint - rather than clustering on one.`,
    })
    process.stderr.write(`[${block.id}] drafted ${draft.pairs.length} pairs, ${draft.hardNegativesB.length} negatives\n`)

    const rendered = JSON.stringify(
      {
        firstProfession: block.registerA,
        secondProfession: block.registerB,
        pairs: draft.pairs,
        hardNegativesB: draft.hardNegativesB,
      },
      null,
      1,
    )
    const pairVotes = new Map<string, number>()
    const negVotes = new Map<string, number>()
    for (const { id, lens } of LENSES) {
      const verdict = await generateStructured(llm, {
        system: refereeSystem(lens),
        schemaName: 'verdicts',
        schema: VerdictSchema,
        user: rendered,
      })
      for (const v of verdict.pairVerdicts) {
        if (v.keep) pairVotes.set(v.termA, (pairVotes.get(v.termA) ?? 0) + 1)
      }
      for (const v of verdict.negativeVerdicts) {
        if (v.keep) negVotes.set(v.term, (negVotes.get(v.term) ?? 0) + 1)
      }
      const kept = verdict.pairVerdicts.filter((v) => v.keep).length
      process.stderr.write(`[${block.id}] referee ${id}: kept ${kept}/${verdict.pairVerdicts.length} pairs\n`)
    }

    // Majority keeps, then trim to size by votes. Ties break on the draft's own
    // order, which is fixed before any referee ran.
    const survivingPairs = draft.pairs
      .map((p, i) => ({ ...p, votes: pairVotes.get(p.termA) ?? 0, order: i }))
      .filter((p) => p.votes >= 2)
      .sort((a, b) => b.votes - a.votes || a.order - b.order)
      .slice(0, KEEP_PAIRS)
      .map(({ order: _order, ...p }) => p)
    const survivingNegatives = draft.hardNegativesB
      .map((n, i) => ({ ...n, votes: negVotes.get(n.term) ?? 0, order: i }))
      .filter((n) => n.votes >= 2)
      .sort((a, b) => b.votes - a.votes || a.order - b.order)
      .slice(0, KEEP_NEGATIVES)
      .map(({ order: _order, ...n }) => n)

    if (survivingPairs.length < KEEP_PAIRS) {
      process.stderr.write(
        `[${block.id}] WARNING only ${survivingPairs.length}/${KEEP_PAIRS} pairs survived; block ships short rather than backfilled\n`,
      )
    }
    blocks.push({
      id: block.id,
      registerA: block.registerA,
      registerB: block.registerB,
      surfaceExpectation: block.surfaceExpectation,
      pairs: survivingPairs,
      hardNegativesB: survivingNegatives,
      refereeCount: LENSES.length,
      survived: survivingPairs.length,
      proposed: draft.pairs.length,
    })
  }

  const out = {
    design: `per-block draft (${PROPOSE_PAIRS} concept pairs + ${PROPOSE_NEGATIVES} hard negatives), three adversarial referees (equivalence, register-nativeness, overlap-and-negatives), majority keep, trimmed to ${KEEP_PAIRS} pairs + ${KEEP_NEGATIVES} negatives by votes; register pairs hand-chosen for spread in expected surface overlap and disjoint from term-pairs.json; authored geometry-blind; frozen before any embedding scoring`,
    purpose:
      'confirmatory corpus for the definition-pivot trial; term-pairs.json is spent (five scored arms) and cannot confirm anything',
    generatedBy: `${llm.id} (Claude-family author; scored instrument is a different provider)`,
    usage: { ...ledger.total(), calls: ledger.calls() },
    blocks,
  }
  const path = new URL('./term-pairs-v2.json', import.meta.url)
  await writeFile(path, `${JSON.stringify(out, null, 1)}\n`)
  process.stderr.write(
    `wrote term-pairs-v2.json: ${blocks.reduce((n, b) => n + b.pairs.length, 0)} pairs across ${blocks.length} blocks, ${ledger.calls()} calls\n`,
  )
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`)
  process.exit(1)
})
