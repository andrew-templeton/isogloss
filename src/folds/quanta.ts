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
 *
 * TERMINOLOGY WARNING, since this module contains the collision itself: a
 * `figure` here is a NUMBER (a quantity appearing in the prose, matched by
 * `NUMBER_RE`), which is the sense the accounting has always used. A drawing
 * is a `diagram`. The two are counted differently and in opposite directions -
 * a number SPENDS a quantum, a diagram can SAVE several - so the names are
 * kept distinct rather than unified.
 *
 * Diagram credit is the whole reason the diagram treatment exists. Prose
 * treatments either spend budget (`inline-gloss`, `introduce-then-use`), are
 * free but passive (`hover-gloss`), or are budget-neutral (`substitute`). A
 * diagram is the only treatment that can lower a fold's quanta count without
 * deleting content: the reader takes a figure in one glance, so the novel
 * terms and numbers it carries collapse into the diagram's single quantum.
 *
 * Two constraints on that credit, both of which keep it from being free money:
 * absorption is per-fold (a diagram cannot retroactively pay for a term whose
 * first use was two folds earlier), and an absorbed term still counts as
 * INTRODUCED - the diagram is where the reader met it, so a later bare use is
 * free exactly as it would be after an inline introduction.
 */

import { tokenize } from '../distribution/tokenize.js'

/**
 * A diagram placed in the source, and the novel material it carries.
 *
 * `absorbs` may name flagged terms (matched case-insensitively) and/or numeric
 * figures (matched as they appear in the prose, e.g. `"65%"`). Anything named
 * that does not occur in the diagram's own fold is ignored rather than
 * credited - see the per-fold constraint above.
 */
export type DiagramPlacement = {
  readonly id: string
  /** Character offset in the source text where the diagram sits. */
  readonly at: number
  /** Novel terms and/or numeric figures this diagram carries. */
  readonly absorbs: readonly string[]
}

export type Fold = {
  readonly index: number
  readonly start: number
  readonly end: number
  /** First-use non-native terms in this fold that spend a quantum. */
  readonly novelTerms: readonly string[]
  /** Distinct numeric figures in this fold that spend a quantum. */
  readonly figures: readonly string[]
  /** Ids of diagrams placed in this fold. Each spends exactly one quantum. */
  readonly diagrams: readonly string[]
  /**
   * First-use terms and numbers carried by a diagram in this fold, so charged
   * to the diagram rather than to themselves. Reported for auditability: the
   * credit should be inspectable, not implicit in a lower total.
   */
  readonly absorbed: readonly string[]
  readonly quanta: number
  readonly cap: number
  readonly overloaded: boolean
}

const NUMBER_RE = /(?:\$|€|£)?\d[\d,.]*(?:%|k|m|bn|b)?/gi

export const foldReport = (
  text: string,
  nonNativeTerms: ReadonlySet<string>,
  opts: {
    readonly foldWords?: number
    readonly cap?: number
    /** Diagrams placed in the source. Omit for the prose-only accounting. */
    readonly diagrams?: readonly DiagramPlacement[]
  } = {},
): Fold[] => {
  const foldWords = opts.foldWords ?? 180
  const cap = opts.cap ?? 4
  const diagrams = opts.diagrams ?? []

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

    // Diagrams sitting in this fold, and the material they pay for. Absorption
    // is scoped to the fold: a diagram cannot credit a term introduced earlier.
    const placed = diagrams.filter((d) => d.at >= f.start && d.at < f.end)
    const absorbSet = new Set<string>()
    for (const d of placed) {
      for (const a of d.absorbs) absorbSet.add(a.toLowerCase())
    }

    const novelTerms: string[] = []
    const absorbed: string[] = []
    for (const tok of tokenize(slice)) {
      if (!nonNativeTerms.has(tok.term)) continue
      if (seenTerms.has(tok.term)) continue
      // First use either way: the diagram is where the reader met the term, so
      // it counts as introduced and a later bare use is free.
      seenTerms.add(tok.term)
      if (absorbSet.has(tok.term)) absorbed.push(tok.term)
      else novelTerms.push(tok.term)
    }

    const allFigures = [...new Set([...slice.matchAll(NUMBER_RE)].map((m) => m[0]))]
    const figures: string[] = []
    for (const fig of allFigures) {
      if (absorbSet.has(fig.toLowerCase())) absorbed.push(fig)
      else figures.push(fig)
    }

    const quanta = novelTerms.length + figures.length + placed.length
    return {
      index,
      start: f.start,
      end: f.end,
      novelTerms,
      figures,
      diagrams: placed.map((d) => d.id),
      absorbed,
      quanta,
      cap,
      overloaded: quanta > cap,
    }
  })
}
