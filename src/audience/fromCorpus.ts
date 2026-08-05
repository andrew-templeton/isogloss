/**
 * Audience models from a REFERENCE CORPUS instead of a synthetic preset.
 *
 * Feed in what the target reader actually writes and reads - their blog,
 * their public posts, their work documents - and derive a DESCRIBED target
 * distribution:
 *
 * 1. The corpus frequency table itself becomes the audience lexicon
 *    (`buildPlan` accepts it as `audienceTable`), so "native" is measured,
 *    not asserted: a term is native because the reader's own corpus uses it
 *    often, whatever the ambient baseline thinks.
 * 2. Distinctive vocabulary (frequent in the corpus, rare in ambient
 *    English) is extracted deterministically - the register's fingerprint.
 * 3. An LLM writes the persona card and description FROM corpus excerpts
 *    and the distinctive vocabulary, and nominates collision candidates
 *    (which an embedding sweep can then score; see embeddings/collision).
 *
 * The deterministic parts (1-2) run free and offline; only the description
 * pass (3) needs a model.
 */

import { z } from 'zod'
import { fromText, unionTables, zipfOfMax, type FrequencyTable } from '../distribution/frequency.js'
import { generateStructured, type JsonLlm } from '../llm/adapter.js'
import { AudienceModelSchema, type AudienceModel } from './schema.js'

/** Weighted-monoid union of the corpus documents' frequency tables. */
export const tableFromCorpus = (texts: readonly string[]): FrequencyTable =>
  unionTables(texts.map((t) => ({ table: fromText(t), weight: 1 })))

export type DistinctiveTerm = {
  readonly term: string
  readonly corpusZipf: number
  readonly ambientZipf: number
  /** corpusZipf - ambientZipf: how much the register over-uses the term. */
  readonly lift: number
}

/**
 * The register's lexical fingerprint: terms the corpus uses at rates far
 * above ambient English. These are native-tier candidates - and the raw
 * material for collision nomination, since a term both communities use
 * at high rates under different meanings is invisible to frequency math.
 */
export const distinctiveTerms = (
  corpus: FrequencyTable,
  ambient: FrequencyTable,
  opts: { readonly minCorpusZipf?: number; readonly minLift?: number; readonly limit?: number } = {},
): readonly DistinctiveTerm[] => {
  const minCorpusZipf = opts.minCorpusZipf ?? 3.3
  const minLift = opts.minLift ?? 1.0
  const limit = opts.limit ?? 200
  const out: DistinctiveTerm[] = []
  for (const term of Object.keys(corpus.counts)) {
    if (term.length < 3) continue
    const corpusZipf = zipfOfMax(corpus, term)
    if (corpusZipf < minCorpusZipf) continue
    const ambientZipf = zipfOfMax(ambient, term)
    const lift = corpusZipf - (ambientZipf === -Infinity ? 0 : ambientZipf)
    if (lift < minLift) continue
    out.push({ term, corpusZipf, ambientZipf, lift })
  }
  out.sort((a, b) => b.lift - a.lift)
  return out.slice(0, limit)
}

const DescribedAudienceSchema = z.object({
  name: z.string(),
  description: z.string(),
  personaCard: z.string(),
  collisionCandidates: z.array(
    z.object({
      term: z.string(),
      misreadAs: z.string(),
    }),
  ),
  knownConcepts: z.array(z.string()),
})

const excerptsOf = (texts: readonly string[], budgetChars: number): string => {
  const per = Math.max(400, Math.floor(budgetChars / texts.length))
  return texts.map((t, i) => `--- document ${i + 1} ---\n${t.slice(0, per)}`).join('\n\n')
}

/**
 * Full pipeline: corpus texts -> validated AudienceModel. The corpus table
 * is returned alongside so callers can pass it to `buildPlan` as the
 * audience lexicon (the described model carries tiers/collisions/persona;
 * the table carries the distribution itself).
 */
export const audienceFromCorpus = async (
  llm: JsonLlm,
  opts: {
    readonly id: string
    readonly texts: readonly string[]
    readonly ambient: FrequencyTable
    /** Who this corpus belongs to, if known - grounds the persona card. */
    readonly hint?: string
  },
): Promise<{ audience: AudienceModel; table: FrequencyTable; distinctive: readonly DistinctiveTerm[] }> => {
  if (opts.texts.length === 0) throw new Error('audienceFromCorpus: no corpus texts supplied')
  const table = tableFromCorpus(opts.texts)
  const distinctive = distinctiveTerms(table, opts.ambient)

  const described = await generateStructured(llm, {
    schemaName: 'described_audience',
    schema: DescribedAudienceSchema,
    system: [
      'You are profiling the READER represented by a reference corpus: the person or',
      'community that writes and reads these documents. From the excerpts and the',
      'distinctive-vocabulary fingerprint, produce:',
      '- name: the reader in a few words (a role, not a person\'s name).',
      '- description: 2-3 sentences on what they read fluently and what they do not.',
      '- personaCard: a character card for a judge to roleplay - fluencies, gaps,',
      '  patience, what makes them stop trusting a text. Default to a MOTIVATED reader.',
      '- collisionCandidates: terms from general/technical English this reader would',
      '  CONFIDENTLY MISREAD given their register (with the misreading). Only include',
      '  terms where the misreading is plausible and specific; an empty list is valid.',
      '- knownConcepts: 10-30 concept names this reader already owns.',
      'Ground every claim in the corpus evidence; do not invent biography.',
    ].join('\n'),
    user: [
      opts.hint === undefined ? '' : `HINT (who this corpus belongs to): ${opts.hint}\n\n`,
      `DISTINCTIVE VOCABULARY (term, corpus zipf, ambient zipf, lift):\n${distinctive
        .slice(0, 80)
        .map((d) => `${d.term}\t${d.corpusZipf.toFixed(2)}\t${d.ambientZipf === -Infinity ? 'absent' : d.ambientZipf.toFixed(2)}\t+${d.lift.toFixed(2)}`)
        .join('\n')}`,
      '',
      `CORPUS EXCERPTS:\n${excerptsOf(opts.texts, 24000)}`,
    ].join('\n'),
  })

  const audience = AudienceModelSchema.parse({
    id: opts.id,
    name: described.name,
    description: described.description,
    personaCard: described.personaCard,
    nativeTiers: [
      {
        id: 'corpus-distinctive',
        label: 'Distinctive vocabulary measured from the reference corpus',
        terms: distinctive.map((d) => d.term),
      },
    ],
    collisionTerms: described.collisionCandidates,
    knownConcepts: described.knownConcepts,
  })

  return { audience, table, distinctive }
}
