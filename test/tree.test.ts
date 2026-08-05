import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { techTree, validateTree, TechTreeSchema } from '../tree/tech-tree.js'

/** GitHub's heading-anchor slug rule (lowercase, drop punctuation, dash spaces). */
const githubSlug = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')

describe('tech tree', () => {
  it('parses against its own schema', () => {
    expect(() => TechTreeSchema.parse(techTree)).not.toThrow()
  })
  it('is structurally valid (unique ids, resolving up-tier edges, acyclic, honest statuses)', () => {
    expect(validateTree(techTree)).toEqual([])
  })
  it('every node carries a non-trivial gate and falsifier', () => {
    for (const n of techTree.nodes) {
      expect(n.unlockGate.length, n.id).toBeGreaterThan(30)
      expect(n.falsifier.length, n.id).toBeGreaterThan(30)
    }
  })
  it('measured and shipped nodes cite evidence', () => {
    for (const n of techTree.nodes) {
      if (n.status === 'measured' || n.status === 'shipped') {
        expect(n.evidence.length, n.id).toBeGreaterThan(0)
      }
    }
  })
  it('every README.md# evidence anchor resolves to a real heading', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
    const slugs = new Set(
      [...readme.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => githubSlug(m[1] as string)),
    )
    for (const n of techTree.nodes) {
      for (const e of n.evidence) {
        const m = /^README\.md#([^\s(]+)/.exec(e)
        if (m === null) continue
        expect(slugs.has(m[1] as string), `${n.id}: dangling anchor "${e}"`).toBe(true)
      }
    }
  })
  it('the honesty constraint actually fires', () => {
    const bad = {
      goal: 'g',
      nodes: [
        {
          id: 'base',
          title: 'b',
          summary: 's',
          status: 'planned' as const,
          requires: [],
          tier: 0,
          unlockGate: 'gate text long enough to satisfy the length rule here',
          falsifier: 'falsifier text long enough to satisfy the length rule',
          evidence: [],
        },
        {
          id: 'top',
          title: 't',
          summary: 's',
          status: 'measured' as const,
          requires: ['base'],
          tier: 1,
          unlockGate: 'gate text long enough to satisfy the length rule here',
          falsifier: 'falsifier text long enough to satisfy the length rule',
          evidence: ['x'],
        },
      ],
    }
    const problems = validateTree(bad)
    expect(problems.some((p) => p.includes('may not outrank'))).toBe(true)
  })
})
