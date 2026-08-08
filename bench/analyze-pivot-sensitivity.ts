#!/usr/bin/env npx tsx
/**
 * POST-HOC sensitivity check on the definition-pivot trial. Does not and cannot
 * change its verdict.
 *
 * WHAT PROMPTED IT
 *
 * Reading the frozen corpus after the trial ran, two of its 46 pairs turn out to
 * be degenerate: `the incident` is paired with `the incident`, and `incident
 * commander` with `incident commander (IC)`. The overlap referee was told to
 * drop pairs whose two terms share content words and kept these anyway. They are
 * not cross-register pairs at all - there is no isogloss to cross when both
 * professions say the same words - and they hand the raw-term baseline a free
 * exact match.
 *
 * WHY THIS IS A SEPARATE SCRIPT AND NOT AN EDIT
 *
 * Dropping rows after seeing scores is the exact move the trial's
 * pre-registration forbids, and the direction here is self-serving: removing
 * two free wins from the baseline RAISES the treatment arm's delta. So:
 *
 *   - the trial's verdict is whatever it was on the frozen corpus, permanently;
 *   - this runs on the committed rows in bench/results/definition-pivot-trial.json
 *     and never re-embeds anything, so the numbers it reports are the same
 *     vectors the trial scored (re-embedding would move them - see
 *     run-embedding-stability.ts);
 *   - everything it produces is labelled post-hoc and decides nothing.
 *
 * The exclusion criterion is deliberately SCORE-FREE: it reads only the two term
 * strings, so anyone can check it against the corpus without running an
 * embedder. A pair is degenerate iff, after lowercasing, stripping parenthetical
 * suffixes and punctuation, and splitting slash alternates, some alternate of
 * termA equals some alternate of termB, or one whole normalised term contains
 * the other. That catches the two above and nothing else; near-pairs that merely
 * share a word stem (`emulsifying / bringing the sauce together` against
 * `forming a stabilized emulsion`) are genuine cross-register pairs and stay in.
 *
 * What it reports: the primary contrast and the interaction recomputed on the
 * surviving pairs, and the two degenerate pairs' own per-arm ranks so the size
 * of the free win is visible rather than asserted.
 *
 *   npx tsx bench/analyze-pivot-sensitivity.ts
 *
 * Writes bench/results/definition-pivot-sensitivity.json.
 */

import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { bootstrapCi, spearman } from './lib/stats.js'

const ARMS = ['rawNN', 'prefixedSource', 'prefixedBoth', 'oracleDefinition', 'generatedDefinition'] as const
type Arm = (typeof ARMS)[number]

const BOOTSTRAP_REPS = 20_000

type Row = {
  blockId: string
  termA: string
  termB: string
  ranks: Record<Arm, number>
  surfaceSimilarity: number
  rankImprovement: number
}

/** Lowercase, drop parenthetical suffixes and punctuation, collapse whitespace. */
const normalize = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Slash-separated alternates, each normalised; `a / b` offers two names. */
const alternates = (s: string): string[] =>
  s
    .split('/')
    .map(normalize)
    .filter((x) => x.length > 0)

const containsWhole = (haystack: string, needle: string): boolean =>
  haystack === needle || new RegExp(`(^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|\\s)`).test(haystack)

const isDegenerate = (row: Row): boolean => {
  const as = alternates(row.termA)
  const bs = alternates(row.termB)
  for (const a of as) {
    for (const b of bs) {
      if (a === b) return true
      if (containsWhole(a, b) || containsWhole(b, a)) return true
    }
  }
  return false
}

const topK = (rows: readonly Row[], arm: Arm, k: number): number =>
  rows.length === 0 ? 0 : rows.filter((r) => r.ranks[arm] <= k).length / rows.length

const main = async (): Promise<void> => {
  const url = new URL('./results/definition-pivot-trial.json', import.meta.url)
  const trial = JSON.parse(await readFile(url, 'utf8')) as {
    embedder: string
    n: number
    primary: { delta: number; ci95: { lo: number; hi: number }; verdict: string }
    interaction: { rho: number; ci975Bonferroni: { lo: number; hi: number }; confirmed: boolean }
    rows: Row[]
  }

  const degenerate = trial.rows.filter(isDegenerate)
  const kept = trial.rows.filter((r) => !isDegenerate(r))

  const stratum = (r: Row): string => r.blockId
  const primaryDelta = topK(kept, 'generatedDefinition', 1) - topK(kept, 'rawNN', 1)
  const primaryCi = bootstrapCi(
    kept,
    stratum,
    (s) => topK(s, 'generatedDefinition', 1) - topK(s, 'rawNN', 1),
    { reps: BOOTSTRAP_REPS, seed: 0xC0FFEE },
  )
  const rhoStat = (s: readonly Row[]): number =>
    spearman(
      s.map((r) => r.surfaceSimilarity),
      s.map((r) => r.rankImprovement),
    )
  const rho = rhoStat(kept)
  const rhoCi975 = bootstrapCi(kept, stratum, rhoStat, { reps: BOOTSTRAP_REPS, seed: 0x5EA12, level: 0.975 })

  const out = {
    status: 'POST-HOC. Reported for completeness; decides nothing. The trial verdict stands on the frozen corpus.',
    source: 'bench/results/definition-pivot-trial.json (committed rows; nothing re-embedded)',
    embedder: trial.embedder,
    exclusionCriterion:
      'score-free: after lowercasing, removing parentheticals and punctuation, and splitting slash alternates, some alternate of termA equals some alternate of termB, or one whole normalised term contains the other',
    excluded: degenerate.map((r) => ({
      blockId: r.blockId,
      termA: r.termA,
      termB: r.termB,
      surfaceSimilarity: r.surfaceSimilarity,
      ranks: r.ranks,
    })),
    n: { frozen: trial.rows.length, excluded: degenerate.length, kept: kept.length },
    frozen: {
      primaryDelta: trial.primary.delta,
      primaryCi95: trial.primary.ci95,
      verdict: trial.primary.verdict,
      rho: trial.interaction.rho,
      rhoCi975: trial.interaction.ci975Bonferroni,
      interactionConfirmed: trial.interaction.confirmed,
    },
    afterExclusion: {
      perArmTop1: Object.fromEntries(ARMS.map((arm) => [arm, topK(kept, arm, 1)])) as Record<Arm, number>,
      primaryDelta,
      primaryCi95: primaryCi,
      wouldAdvance: primaryDelta > 0 && primaryCi.lo > 0,
      rho,
      rhoCi975,
      wouldConfirmInteraction: rho < 0 && rhoCi975.hi < 0,
    },
    reading:
      'the exclusion removes free exact matches from the raw-term baseline, so it moves the primary delta in the treatment arm\'s favour by construction. That is why it cannot be allowed to decide the trial, and why the direction of the move is not evidence for the pivot.',
  }
  await writeFile(new URL('./results/definition-pivot-sensitivity.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`)

  process.stdout.write(`\nexcluded ${degenerate.length} of ${trial.rows.length} pairs as degenerate:\n`)
  for (const r of degenerate) {
    process.stdout.write(
      `  ${r.blockId}: ${JSON.stringify(r.termA)} / ${JSON.stringify(r.termB)}  cos ${r.surfaceSimilarity.toFixed(3)}` +
        `  raw rank ${r.ranks.rawNN}, generated rank ${r.ranks.generatedDefinition}\n`,
    )
  }
  process.stdout.write(`\nfrozen      primary ${trial.primary.delta >= 0 ? '+' : ''}${trial.primary.delta.toFixed(4)}`)
  process.stdout.write(` CI [${trial.primary.ci95.lo.toFixed(4)}, ${trial.primary.ci95.hi.toFixed(4)}] -> ${trial.primary.verdict}\n`)
  process.stdout.write(`post-hoc    primary ${primaryDelta >= 0 ? '+' : ''}${primaryDelta.toFixed(4)}`)
  process.stdout.write(
    ` CI [${primaryCi.lo.toFixed(4)}, ${primaryCi.hi.toFixed(4)}] -> ${out.afterExclusion.wouldAdvance ? 'would advance' : 'still ambiguous'}\n`,
  )
  process.stdout.write(
    `\nfrozen      rho ${trial.interaction.rho.toFixed(4)} 97.5% [${trial.interaction.ci975Bonferroni.lo.toFixed(3)}, ${trial.interaction.ci975Bonferroni.hi.toFixed(3)}]\n`,
  )
  process.stdout.write(
    `post-hoc    rho ${rho.toFixed(4)} 97.5% [${rhoCi975.lo.toFixed(3)}, ${rhoCi975.hi.toFixed(3)}]` +
      ` -> ${out.afterExclusion.wouldConfirmInteraction ? 'would confirm' : 'still not confirmed'}\n\n`,
  )
  for (const arm of ARMS) {
    process.stdout.write(`  ${arm.padEnd(20)} top-1 ${topK(kept, arm, 1).toFixed(4)}  (frozen ${topK(trial.rows, arm, 1).toFixed(4)})\n`)
  }
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`)
  process.exit(1)
})
