/**
 * Fold-quanta accounting for plain-text/markdown surfaces.
 *
 * The document is a constrained-bandwidth channel: the reader absorbs a
 * bounded number of NOVEL discrete quanta per screenful ("fold"). Familiar
 * material costs nothing; a first-use non-native term or a new numeric figure
 * costs one quantum. Only novelty spends capacity.
 *
 * For text surfaces a fold is approximated as a window of `foldWords` words
 * aligned to paragraph boundaries (a rendered-DOM fold profiler is the
 * higher-fidelity instrument for HTML surfaces; this module is the
 * surface-agnostic approximation).
 */

import { tokenize } from '../distribution/tokenize.js'

export type Fold = {
  readonly index: number
  readonly start: number
  readonly end: number
  /** First-use non-native terms in this fold. */
  readonly novelTerms: readonly string[]
  /** Distinct numeric figures in this fold. */
  readonly figures: readonly string[]
  readonly quanta: number
  readonly cap: number
  readonly overloaded: boolean
}

const NUMBER_RE = /(?:\$|€|£)?\d[\d,.]*(?:%|k|m|bn|b)?/gi

export const foldReport = (
  text: string,
  nonNativeTerms: ReadonlySet<string>,
  opts: { readonly foldWords?: number; readonly cap?: number } = {},
): Fold[] => {
  const foldWords = opts.foldWords ?? 180
  const cap = opts.cap ?? 4

  // Paragraph boundaries: never split a paragraph across folds; a paragraph
  // longer than a fold becomes its own fold.
  const paragraphs: { start: number; end: number; words: number }[] = []
  let cursor = 0
  for (const para of text.split(/\n\s*\n/)) {
    const start = text.indexOf(para, cursor)
    const end = start + para.length
    cursor = end
    const words = para.split(/\s+/).filter((w) => w.length > 0).length
    if (words > 0) paragraphs.push({ start, end, words })
  }

  const folds: { start: number; end: number }[] = []
  let acc = 0
  let foldStart: number | undefined
  for (const p of paragraphs) {
    if (foldStart === undefined) foldStart = p.start
    acc += p.words
    if (acc >= foldWords) {
      folds.push({ start: foldStart, end: p.end })
      foldStart = undefined
      acc = 0
    }
  }
  if (foldStart !== undefined) {
    const lastPara = paragraphs[paragraphs.length - 1]
    if (lastPara !== undefined) folds.push({ start: foldStart, end: lastPara.end })
  }

  const seenTerms = new Set<string>()
  return folds.map((f, index) => {
    const slice = text.slice(f.start, f.end)
    const novelTerms: string[] = []
    for (const tok of tokenize(slice)) {
      if (!nonNativeTerms.has(tok.term)) continue
      if (seenTerms.has(tok.term)) continue
      seenTerms.add(tok.term)
      novelTerms.push(tok.term)
    }
    const figures = [...new Set([...slice.matchAll(NUMBER_RE)].map((m) => m[0]))]
    const quanta = novelTerms.length + figures.length
    return {
      index,
      start: f.start,
      end: f.end,
      novelTerms,
      figures,
      quanta,
      cap,
      overloaded: quanta > cap,
    }
  })
}
