/**
 * Node-only helpers: ambient-baseline download + caching, preset loading.
 *
 * The default ambient-English baseline is Peter Norvig's unigram counts
 * derived from the Google Web Trillion Word Corpus
 * (https://norvig.com/ngrams/count_1w.txt, ~333k terms). It is a 2006-era
 * web corpus: modern vocabulary ("onboarding") scores artificially rare,
 * which is exactly what audience native tiers exist to absorb. Swap in any
 * newer table with `tableFromTsv` - the shape is two columns: term<TAB>count.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fromCounts, type FrequencyTable } from './distribution/frequency.js'
import { parseAudienceModel, type AudienceModel } from './audience/schema.js'

const NORVIG_URL = 'https://norvig.com/ngrams/count_1w.txt'

export const tableFromTsv = (tsv: string): FrequencyTable => {
  const counts: Record<string, number> = {}
  for (const line of tsv.split('\n')) {
    const [term, count] = line.trim().split(/\s+/)
    if (term === undefined || count === undefined) continue
    const n = Number(count)
    if (!Number.isFinite(n)) continue
    counts[term.toLowerCase()] = n
  }
  return fromCounts(counts)
}

export const loadAmbientBaseline = async (
  opts: { readonly cachePath?: string } = {},
): Promise<FrequencyTable> => {
  const cachePath = opts.cachePath ?? join(homedir(), '.cache', 'isogloss', 'count_1w.txt')
  if (existsSync(cachePath)) {
    return tableFromTsv(await readFile(cachePath, 'utf8'))
  }
  const res = await fetch(NORVIG_URL)
  if (!res.ok) throw new Error(`failed to download baseline (${res.status}); supply cachePath or a custom table`)
  const text = await res.text()
  await mkdir(dirname(cachePath), { recursive: true })
  await writeFile(cachePath, text, 'utf8')
  return tableFromTsv(text)
}

const PRESET_IDS = ['ambient-english', 'pe-partner', 'software-engineer', 'general-exec'] as const
export type PresetId = (typeof PRESET_IDS)[number]

export const presetIds: readonly PresetId[] = PRESET_IDS

export const loadPreset = async (id: PresetId): Promise<AudienceModel> => {
  const url = new URL(`./audience/presets/${id}.json`, import.meta.url)
  const raw = await readFile(url, 'utf8')
  return parseAudienceModel(JSON.parse(raw))
}

export const loadAudienceFile = async (path: string): Promise<AudienceModel> =>
  parseAudienceModel(JSON.parse(await readFile(path, 'utf8')))
