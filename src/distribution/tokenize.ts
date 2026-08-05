/**
 * Offset-preserving tokenization.
 *
 * Frequency tables alone discard position; a rewrite planner must be able to
 * locate every occurrence of a flagged term in the source text. Every token
 * therefore carries its [start, end) character span in the original string.
 */

export type TokenSpan = {
  readonly term: string
  readonly start: number
  readonly end: number
}

const WORD_RE = /[A-Za-z][A-Za-z''-]*[A-Za-z]|[A-Za-z]/g

export const tokenize = (text: string): TokenSpan[] => {
  const out: TokenSpan[] = []
  for (const match of text.matchAll(WORD_RE)) {
    const raw = match[0]
    out.push({
      term: raw.toLowerCase(),
      start: match.index,
      end: match.index + raw.length,
    })
  }
  return out
}

/**
 * Adjacent-pair bigrams over the token stream. A bigram's span covers both
 * words. Bigrams are only formed within a contiguous run (no intervening
 * sentence-ending punctuation), approximated here by a gap ceiling: if more
 * than `maxGap` characters separate the two words, no bigram is formed.
 */
export const bigrams = (tokens: readonly TokenSpan[], maxGap = 3): TokenSpan[] => {
  const out: TokenSpan[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const a = tokens[i]
    const b = tokens[i + 1]
    if (a === undefined || b === undefined) continue
    if (b.start - a.end > maxGap) continue
    out.push({ term: `${a.term} ${b.term}`, start: a.start, end: b.end })
  }
  return out
}

/**
 * Candidate normal forms for frequency lookup: a term is scored at the MAX
 * frequency over its normal forms so inflections inherit their lemma's
 * commonness ("narrows" inherits "narrow"). Deliberately conservative
 * suffix-stripping; no compound splitting, so repurposed coinages stay
 * visible to the rarity gate instead of decomposing into common parts.
 */
export const normalForms = (term: string): string[] => {
  const forms = new Set<string>([term])
  const add = (s: string): void => {
    if (s.length >= 3) forms.add(s)
  }
  if (term.endsWith("'s") || term.endsWith('’s')) add(term.slice(0, -2))
  if (term.endsWith('ies')) add(`${term.slice(0, -3)}y`)
  if (term.endsWith('es')) add(term.slice(0, -2))
  if (term.endsWith('s') && !term.endsWith('ss')) add(term.slice(0, -1))
  if (term.endsWith('ing')) {
    add(term.slice(0, -3))
    add(`${term.slice(0, -3)}e`)
  }
  if (term.endsWith('ed')) {
    add(term.slice(0, -2))
    add(`${term.slice(0, -1)}`)
  }
  if (term.endsWith('ly')) add(term.slice(0, -2))
  return [...forms]
}
