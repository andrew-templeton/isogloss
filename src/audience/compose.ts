/**
 * Audience composition algebra.
 *
 * Lexical distributions compose as a weighted monoid union; audience models
 * compose by unioning vocabularies/concepts and taking the most conservative
 * capacity constraints. This is what makes synthetic audiences buildable
 * from parts: (career expertise) + (domain) + (register) as weighted layers.
 */

import type { FrequencyTable } from '../distribution/frequency.js'
import { unionTables } from '../distribution/frequency.js'
import type { AudienceModel } from './schema.js'

export const composeLexicons = (
  entries: readonly { readonly table: FrequencyTable; readonly weight?: number }[],
): FrequencyTable => unionTables(entries)

/**
 * Merge audience models. Vocabulary is additive (union of tiers, collisions,
 * banned phrases, known concepts); capacity is conservative (min quanta,
 * min fold size, intersection of channels); the persona card concatenates.
 */
export const mergeAudiences = (
  id: string,
  name: string,
  models: readonly AudienceModel[],
): AudienceModel => {
  if (models.length === 0) throw new Error('mergeAudiences requires at least one model')
  const first = models[0] as AudienceModel
  const channelSets = models.map((m) => new Set(m.channels))
  const channels = first.channels.filter((c) => channelSets.every((s) => s.has(c)))
  const seenCollisions = new Set<string>()
  const collisionTerms = models
    .flatMap((m) => m.collisionTerms)
    .filter((c) => {
      const key = c.term.toLowerCase()
      if (seenCollisions.has(key)) return false
      seenCollisions.add(key)
      return true
    })
  return {
    id,
    name,
    description: models.map((m) => m.name).join(' + '),
    personaCard: models.map((m) => m.personaCard).join('\n\n'),
    zipfThreshold: Math.max(...models.map((m) => m.zipfThreshold)),
    nativeTiers: models.flatMap((m) => m.nativeTiers),
    collisionTerms,
    bannedPhrases: [...new Set(models.flatMap((m) => m.bannedPhrases))],
    knownConcepts: [...new Set(models.flatMap((m) => m.knownConcepts))],
    quantaPerFold: Math.min(...models.map((m) => m.quantaPerFold)),
    foldWords: Math.min(...models.map((m) => m.foldWords)),
    channels,
  }
}
