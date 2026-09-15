/**
 * Resampling and rank statistics shared by bench scripts.
 *
 * These live here rather than in `src/` because they are bench apparatus, not
 * library surface: nothing a consumer of isogloss imports should depend on how
 * its benchmarks compute an interval.
 *
 * `run-definition-pivot-trial.ts` carries its own copies of `bootstrapCi` and
 * `spearman` and is deliberately NOT refactored to import these. That script is
 * a committed pre-registration whose statistics ran exactly as written; editing
 * it after the run, even to de-duplicate, would make the audit trail depend on
 * reading git history to know which version produced the numbers. The
 * duplication is the cost of that guarantee.
 */

/** Deterministic LCG, so every interval in bench/results is reproducible. */
export const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/**
 * Stratified (within-stratum) bootstrap percentile interval.
 *
 * Resampling within strata rather than across the pool keeps each stratum's
 * size fixed, which is what makes the interval a statement about the same
 * design that produced the point estimate.
 */
export const bootstrapCi = <T>(
  rows: readonly T[],
  stratumOf: (row: T) => string,
  f: (sample: readonly T[]) => number,
  args: { readonly reps: number; readonly seed: number; readonly level?: number },
): { lo: number; hi: number } => {
  const byStratum = new Map<string, T[]>()
  for (const r of rows) {
    const key = stratumOf(r)
    const arr = byStratum.get(key) ?? []
    arr.push(r)
    byStratum.set(key, arr)
  }
  const rand = lcg(args.seed)
  const stats: number[] = []
  for (let i = 0; i < args.reps; i++) {
    const sample: T[] = []
    for (const arr of byStratum.values()) {
      for (let j = 0; j < arr.length; j++) sample.push(arr[Math.floor(rand() * arr.length)] as T)
    }
    stats.push(f(sample))
  }
  stats.sort((a, b) => a - b)
  const tail = (1 - (args.level ?? 0.95)) / 2
  return {
    lo: stats[Math.floor(args.reps * tail)] as number,
    hi: stats[Math.min(args.reps - 1, Math.floor(args.reps * (1 - tail)))] as number,
  }
}

/** Average ranks, so tied values share a rank rather than taking an arbitrary order. */
export const averageRanks = (xs: readonly number[]): number[] => {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x)
  const out = new Array<number>(xs.length)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j + 1 < order.length && (order[j + 1] as { x: number }).x === (order[i] as { x: number }).x) j++
    const avg = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) out[(order[k] as { i: number }).i] = avg
    i = j + 1
  }
  return out
}

/**
 * Spearman rho via Pearson on average ranks. Returns 0 when either side is
 * constant, since a correlation with a constant is undefined rather than zero
 * and 0 is the only answer that cannot be mistaken for evidence.
 */
export const spearman = (xs: readonly number[], ys: readonly number[]): number => {
  if (xs.length < 3) return 0
  const rx = averageRanks(xs)
  const ry = averageRanks(ys)
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length
  const my = ry.reduce((a, b) => a + b, 0) / ry.length
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < rx.length; i++) {
    const a = (rx[i] as number) - mx
    const b = (ry[i] as number) - my
    num += a * b
    dx += a * a
    dy += b * b
  }
  return dx === 0 || dy === 0 ? 0 : num / Math.sqrt(dx * dy)
}
