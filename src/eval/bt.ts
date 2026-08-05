/**
 * Bradley-Terry model fitting for method tournaments.
 *
 * Given blinded pairwise outcomes ("method A's output beat method B's on
 * this passage"), fits per-method abilities via the standard MM algorithm
 * (Hunter 2004) with a small pseudo-count so undefeated methods stay
 * finite. Abilities are reported on the log scale, zero-centered; the win
 * probability implied for A over B is sigmoid(abilityA - abilityB).
 */

export type PairwiseOutcome = {
  readonly winner: string
  readonly loser: string
}

export type BtFit = {
  readonly abilities: ReadonlyMap<string, number>
  /** Implied P(a beats b) under the fitted model. */
  readonly winProbability: (a: string, b: string) => number
  readonly comparisons: number
  readonly iterations: number
}

export const fitBradleyTerry = (
  outcomes: readonly PairwiseOutcome[],
  opts: { readonly maxIterations?: number; readonly tolerance?: number; readonly pseudoCount?: number } = {},
): BtFit => {
  const maxIterations = opts.maxIterations ?? 1000
  const tolerance = opts.tolerance ?? 1e-10
  const pseudoCount = opts.pseudoCount ?? 0.5

  const players = [...new Set(outcomes.flatMap((o) => [o.winner, o.loser]))].sort()
  if (players.length < 2) throw new Error('fitBradleyTerry: need at least 2 distinct methods')
  const index = new Map(players.map((p, i) => [p, i]))
  const n = players.length

  // wins[i][j] = times i beat j, plus a symmetric pseudo-count that acts as
  // a draw-flavored prior (keeps undefeated methods off +Infinity).
  const wins: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(pseudoCount))
  for (let i = 0; i < n; i++) {
    const row = wins[i] as number[]
    row[i] = 0
  }
  for (const o of outcomes) {
    const w = index.get(o.winner) as number
    const l = index.get(o.loser) as number
    if (w === l) continue
    const row = wins[w] as number[]
    row[l] = (row[l] as number) + 1
  }

  let p = new Array<number>(n).fill(1)
  let iterations = 0
  for (; iterations < maxIterations; iterations++) {
    const next = new Array<number>(n).fill(0)
    let maxDelta = 0
    for (let i = 0; i < n; i++) {
      let winTotal = 0
      let denom = 0
      for (let j = 0; j < n; j++) {
        if (j === i) continue
        const wij = (wins[i] as number[])[j] as number
        const wji = (wins[j] as number[])[i] as number
        winTotal += wij
        denom += (wij + wji) / ((p[i] as number) + (p[j] as number))
      }
      next[i] = denom === 0 ? (p[i] as number) : winTotal / denom
    }
    // Normalize to geometric mean 1 to pin the gauge freedom.
    const logMean = next.reduce((a, x) => a + Math.log(x), 0) / n
    for (let i = 0; i < n; i++) {
      next[i] = (next[i] as number) / Math.exp(logMean)
      maxDelta = Math.max(maxDelta, Math.abs((next[i] as number) - (p[i] as number)))
    }
    p = next
    if (maxDelta < tolerance) break
  }

  const abilities = new Map(players.map((pl, i) => [pl, Math.log(p[i] as number)]))
  return {
    abilities,
    winProbability: (a, b) => {
      const da = abilities.get(a)
      const db = abilities.get(b)
      if (da === undefined || db === undefined) throw new Error(`unknown method: ${da === undefined ? a : b}`)
      return 1 / (1 + Math.exp(-(da - db)))
    },
    comparisons: outcomes.length,
    iterations,
  }
}

/** Simple nonparametric bootstrap over outcomes for ability CIs. */
export const bootstrapAbilities = (
  outcomes: readonly PairwiseOutcome[],
  opts: { readonly resamples?: number; readonly seed?: number } = {},
): ReadonlyMap<string, { readonly lo: number; readonly hi: number }> => {
  const resamples = opts.resamples ?? 500
  // Deterministic LCG so benchmark reruns reproduce byte-identical results.
  let state = opts.seed ?? 42
  const rand = (): number => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
  const samples = new Map<string, number[]>()
  for (let r = 0; r < resamples; r++) {
    const draw = Array.from({ length: outcomes.length }, () => outcomes[Math.floor(rand() * outcomes.length)] as PairwiseOutcome)
    const fit = fitBradleyTerry(draw)
    for (const [k, v] of fit.abilities) {
      const arr = samples.get(k)
      if (arr === undefined) samples.set(k, [v])
      else arr.push(v)
    }
  }
  const out = new Map<string, { lo: number; hi: number }>()
  for (const [k, arr] of samples) {
    arr.sort((a, b) => a - b)
    out.set(k, {
      lo: arr[Math.floor(arr.length * 0.025)] as number,
      hi: arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.975))] as number,
    })
  }
  return out
}
