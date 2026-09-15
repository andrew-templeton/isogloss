import { createHash } from 'node:crypto'
import { z } from 'zod'

const text = z.string().trim().min(1)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const presentationDigest = (html: string): string => createHash('sha256').update(html, 'utf8').digest('hex')

/** Trusted operator templates only. This is an integrity contract, not an HTML sanitizer. */
export const ReaderPresentationSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal('trusted-html'), id: text,
  html: z.string().min(1).max(1_000_000), htmlDigest: hash,
  template: z.object({ id: text, version: text, implementationDigest: hash }).strict(),
  expectedViewports: z.array(z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict()).min(1),
}).strict().refine(value => presentationDigest(value.html) === value.htmlDigest, 'Presentation bytes changed')
export type ReaderPresentation = z.infer<typeof ReaderPresentationSchema>

const viewport = z.object({ width: z.number().finite().positive(), height: z.number().finite().positive(), devicePixelRatio: z.number().finite().positive() }).strict()
export const ReaderPresentationViewSchema = z.object({
  id: text, trialId: text, side: z.enum(['A', 'B']), phase: z.enum(['first-exposure', 'preference', 'fidelity']),
  presentationDigest: hash, mode: z.literal('sandboxed-iframe'),
  viewport, hostViewport: viewport, toolbarPixels: z.number().finite().nonnegative(),
  openedAt: z.number().finite().nonnegative(), closedAt: z.number().finite().nonnegative(),
  userAgent: text,
  events: z.array(z.object({
    kind: z.enum(['loaded', 'resize', 'scroll', 'click', 'toggle']), at: z.number().finite().nonnegative(),
    scrollY: z.number().finite().nonnegative(), viewport, target: text.optional(),
  }).strict()).min(1).max(500),
}).strict().refine(value => value.closedAt >= value.openedAt && value.events.some(event => event.kind === 'loaded')
  && value.events.every(event => event.at >= value.openedAt && event.at <= value.closedAt), 'Incomplete presentation opening')
export type ReaderPresentationView = z.infer<typeof ReaderPresentationViewSchema>

/** Network, forms, extra frames and parent navigation stay disabled. Trusted inline script bytes are hash-bound. */
export function presentationCsp(presentation: ReaderPresentation): string {
  ReaderPresentationSchema.parse(presentation)
  const scripts = [...presentation.html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => `'sha256-${createHash('sha256').update(match[1] ?? '', 'utf8').digest('base64')}'`)
  return `sandbox allow-scripts; default-src 'none'; script-src ${scripts.length ? scripts.join(' ') : "'none'"}; style-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`
}
