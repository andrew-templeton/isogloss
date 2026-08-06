#!/usr/bin/env npx tsx
/**
 * Data-driven SVG renderer for the tech tree. All geometry is computed from
 * the typed tree (tiers -> columns, prerequisite edges -> beziers); nothing
 * is hand-placed, so re-rendering after a tree edit is `npx tsx tree/render.ts`.
 */

import { writeFile } from 'node:fs/promises'
import { techTree, validateTree, type NodeStatus, type TechNode } from './tech-tree.js'

const STATUS_STYLE: Record<NodeStatus, { stroke: string; fill: string; text: string; dash?: string }> = {
  measured: { stroke: '#10b981', fill: '#022c22', text: '#34d399' },
  shipped: { stroke: '#38bdf8', fill: '#082f49', text: '#7dd3fc' },
  building: { stroke: '#f59e0b', fill: '#3b2005', text: '#fbbf24' },
  planned: { stroke: '#52525b', fill: '#111113', text: '#a1a1aa', dash: '4 3' },
}

const BG = '#09090b'
const EDGE = '#3f3f46'
const TITLE = '#fafafa'
const GATE_TEXT = '#a1a1aa'
const FONT = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"

const NODE_W = 208
const COL_GAP = 64
const ROW_GAP = 22
const MARGIN = 28
const HEADER_H = 74

const esc = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const wrap = (text: string, maxChars: number, maxLines: number): string[] => {
  const words = text.split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    if (line === '') line = w
    else if ((line + ' ' + w).length <= maxChars) line = `${line} ${w}`
    else {
      lines.push(line)
      line = w
    }
  }
  if (line !== '') lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    kept[maxLines - 1] = `${(kept[maxLines - 1] ?? '').slice(0, maxChars - 1)}…`
    return kept
  }
  return lines
}

type Placed = TechNode & { x: number; y: number; w: number; h: number; gateLines: string[] }

const layout = (): { placed: Placed[]; width: number; height: number } => {
  const tiers = new Map<number, TechNode[]>()
  for (const n of techTree.nodes) {
    const arr = tiers.get(n.tier)
    if (arr === undefined) tiers.set(n.tier, [n])
    else arr.push(n)
  }
  const tierIds = [...tiers.keys()].sort((a, b) => a - b)
  const colX = new Map(tierIds.map((t, i) => [t, MARGIN + i * (NODE_W + COL_GAP)]))
  const width = MARGIN * 2 + tierIds.length * NODE_W + (tierIds.length - 1) * COL_GAP

  const measure = (n: TechNode): { h: number; gateLines: string[] } => {
    // Never truncate a gate: the v0.4 fired-falsifier nodes carry long
    // verdict-bearing text, and an ellipsis would hide exactly the part
    // that records what happened. Nodes grow instead.
    const gateLines = wrap(`Gate: ${n.unlockGate}`, 40, 26)
    return { h: 46 + gateLines.length * 11 + 10, gateLines }
  }

  // Column stack heights first, to center every column on a common midline.
  const stackH = (ns: TechNode[]): number =>
    ns.reduce((a, n) => a + measure(n).h, 0) + ROW_GAP * (ns.length - 1)
  const maxStack = Math.max(...tierIds.map((t) => stackH(tiers.get(t) as TechNode[])))
  const midY = HEADER_H + MARGIN + maxStack / 2
  const height = HEADER_H + MARGIN * 2 + maxStack

  const placed: Placed[] = []
  const centerOf = new Map<string, number>()
  for (const t of tierIds) {
    const ns = [...(tiers.get(t) as TechNode[])]
    // Order within the column by mean prerequisite center-y to reduce crossings.
    const meanReqY = (n: TechNode): number => {
      const ys = n.requires.map((r) => centerOf.get(r)).filter((y): y is number => y !== undefined)
      return ys.length === 0 ? midY : ys.reduce((a, b) => a + b, 0) / ys.length
    }
    ns.sort((a, b) => meanReqY(a) - meanReqY(b))
    let y = midY - stackH(ns) / 2
    for (const n of ns) {
      const { h, gateLines } = measure(n)
      placed.push({ ...n, x: colX.get(t) as number, y, w: NODE_W, h, gateLines })
      centerOf.set(n.id, y + h / 2)
      y += h + ROW_GAP
    }
  }
  return { placed, width, height }
}

const render = (): string => {
  const problems = validateTree(techTree)
  if (problems.length > 0) throw new Error(`invalid tree:\n${problems.join('\n')}`)

  const { placed, width, height: layoutHeight } = layout()
  const byId = new Map(placed.map((p) => [p.id, p]))
  const parts: string[] = []

  // Header: goal + legend.
  parts.push(
    `<text x="${MARGIN}" y="${MARGIN + 8}" fill="${TITLE}" font-size="15" font-weight="700">isogloss tech tree</text>`,
    `<text x="${MARGIN}" y="${MARGIN + 28}" fill="${GATE_TEXT}" font-size="11">${esc(techTree.goal)}</text>`,
  )
  const legendEntries: [NodeStatus, string][] = [
    ['measured', 'measured (bench evidence)'],
    ['shipped', 'shipped (unit-tested)'],
    ['building', 'building'],
    ['planned', 'planned'],
  ]
  let lx = width - MARGIN - 4 - legendEntries.reduce((a, [, label]) => a + label.length * 5.6 + 26, 0)
  for (const [status, label] of legendEntries) {
    const s = STATUS_STYLE[status]
    parts.push(
      `<rect x="${lx}" y="${MARGIN - 2}" width="12" height="12" rx="3" fill="${s.fill}" stroke="${s.stroke}"${s.dash === undefined ? '' : ` stroke-dasharray="${s.dash}"`}/>`,
      `<text x="${lx + 18}" y="${MARGIN + 8}" fill="${GATE_TEXT}" font-size="10">${esc(label)}</text>`,
    )
    lx += label.length * 5.6 + 26
  }

  // Edges under nodes. A default bezier is collision-tested against every
  // node box it might cross; edges that would pass through a node reroute
  // through the top or bottom corridor instead (lane-offset so corridor
  // edges don't overdraw each other).
  const PAD = 6
  type Pt = readonly [number, number]
  type Segment = { readonly kind: 'C'; readonly pts: readonly [Pt, Pt, Pt, Pt] } | { readonly kind: 'L'; readonly pts: readonly [Pt, Pt] }
  const pointHits = (px: number, py: number, skip: Set<string>): boolean => {
    for (const b of placed) {
      if (skip.has(b.id)) continue
      if (px > b.x - PAD && px < b.x + b.w + PAD && py > b.y - PAD && py < b.y + b.h + PAD) return true
    }
    return false
  }
  // Every candidate route - default bezier AND corridor detours - is sampled
  // against every node box. v0.3 only tested the default bezier; once nodes
  // grew to fit untruncated gate text, untested corridor entry/exit segments
  // started clipping nodes in the target's column.
  const pathHits = (segments: readonly Segment[], skip: Set<string>): boolean => {
    for (const seg of segments) {
      for (let i = 1; i < 24; i += 1) {
        const t = i / 24
        const u = 1 - t
        let px: number
        let py: number
        if (seg.kind === 'C') {
          const [p0, p1, p2, p3] = seg.pts
          px = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
          py = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
        } else {
          const [p0, p1] = seg.pts
          px = p0[0] + (p1[0] - p0[0]) * t
          py = p0[1] + (p1[1] - p0[1]) * t
        }
        if (pointHits(px, py, skip)) return true
      }
    }
    return false
  }
  const toPathD = (segments: readonly Segment[]): string => {
    const first = segments[0] as Segment
    const start = first.pts[0]
    const cmds = segments.map((seg) =>
      seg.kind === 'C'
        ? `C ${seg.pts[1][0]} ${seg.pts[1][1]}, ${seg.pts[2][0]} ${seg.pts[2][1]}, ${seg.pts[3][0]} ${seg.pts[3][1]}`
        : `L ${seg.pts[1][0]} ${seg.pts[1][1]}`,
    )
    return `M ${start[0]} ${start[1]} ${cmds.join(' ')}`
  }
  const defaultRoute = (x1: number, y1: number, x2: number, y2: number): Segment[] => {
    const mx = (x1 + x2) / 2
    return [{ kind: 'C', pts: [[x1, y1], [mx, y1], [mx, y2], [x2, y2]] }]
  }
  const corridorRoute = (x1: number, y1: number, x2: number, y2: number, cy: number, bend: number): Segment[] => [
    { kind: 'C', pts: [[x1, y1], [x1 + bend, y1], [x1 + bend, cy], [x1 + bend * 2, cy]] },
    { kind: 'L', pts: [[x1 + bend * 2, cy], [x2 - bend * 2, cy]] },
    { kind: 'C', pts: [[x2 - bend * 2, cy], [x2 - bend, cy], [x2 - bend, y2], [x2, y2]] },
  ]
  const stackTop = Math.min(...placed.map((p) => p.y))
  const stackBottom = Math.max(...placed.map((p) => p.y + p.h))
  let topLanes = 0
  let bottomLanes = 0
  let maxEdgeY = 0
  for (const n of placed) {
    for (const r of n.requires) {
      const from = byId.get(r)
      if (from === undefined) continue
      const x1 = from.x + from.w
      const y1 = from.y + from.h / 2
      const x2 = n.x
      const y2 = n.y + n.h / 2
      const dashed = n.status === 'planned' ? ' stroke-dasharray="4 3"' : ''
      const skip = new Set([from.id, n.id])

      let route = defaultRoute(x1, y1, x2, y2)
      if (pathHits(route, skip)) {
        const preferTop = (y1 + y2) / 2 < (stackTop + stackBottom) / 2
        const corridors: ('top' | 'bottom')[] = preferTop ? ['top', 'bottom'] : ['bottom', 'top']
        let found: { segments: Segment[]; corridor: 'top' | 'bottom'; cy: number } | undefined
        outer: for (const corridor of corridors) {
          const lane = corridor === 'top' ? topLanes : bottomLanes
          const cy = corridor === 'top' ? stackTop - 14 - (lane + 1) * 7 : stackBottom + 14 + (lane + 1) * 7
          for (const bend of [36, 60, 90]) {
            const candidate = corridorRoute(x1, y1, x2, y2, cy, bend)
            if (!pathHits(candidate, skip)) {
              found = { segments: candidate, corridor, cy }
              break outer
            }
          }
        }
        if (found === undefined) {
          // Least-bad fallback: bottom corridor, widest bend, own lane.
          const cy = stackBottom + 14 + (bottomLanes + 1) * 7
          found = { segments: corridorRoute(x1, y1, x2, y2, cy, 90), corridor: 'bottom', cy }
        }
        if (found.corridor === 'top') topLanes += 1
        else bottomLanes += 1
        maxEdgeY = Math.max(maxEdgeY, found.cy)
        route = found.segments
      }
      parts.push(
        `<path d="${toPathD(route)}" fill="none" stroke="${EDGE}" stroke-width="1.4"${dashed}/>`,
        `<circle cx="${x2}" cy="${y2}" r="2.4" fill="${EDGE}"/>`,
      )
    }
  }

  // Nodes.
  for (const n of placed) {
    const s = STATUS_STYLE[n.status]
    parts.push(
      `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" fill="${s.fill}" stroke="${s.stroke}" stroke-width="1.4"${s.dash === undefined ? '' : ` stroke-dasharray="${s.dash}"`}/>`,
      `<text x="${n.x + 12}" y="${n.y + 19}" fill="${TITLE}" font-size="12" font-weight="600">${esc(n.title)}</text>`,
      `<text x="${n.x + 12}" y="${n.y + 34}" fill="${s.text}" font-size="9" font-weight="600">${n.status.toUpperCase()}</text>`,
    )
    n.gateLines.forEach((line, i) => {
      parts.push(
        `<text x="${n.x + 12}" y="${n.y + 48 + i * 11}" fill="${GATE_TEXT}" font-size="8.5">${esc(line)}</text>`,
      )
    })
  }

  // Canvas grows to cover any bottom-corridor lanes (their count is only
  // known after collision-testing the edges above).
  const height = Math.max(layoutHeight, Math.ceil(maxEdgeY) + 16)
  parts.unshift(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${FONT}">`,
    `<rect width="${width}" height="${height}" fill="${BG}"/>`,
  )
  parts.push('</svg>')
  return parts.join('\n')
}

const main = async (): Promise<void> => {
  const svg = render()
  const out = new URL('../assets/tech-tree.svg', import.meta.url)
  await writeFile(out, svg, 'utf8')
  console.log(`wrote ${out.pathname}`)
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
