import { describe, expect, it } from 'vitest'

// The integration is executable JavaScript for an optional external host. Load
// its built-checkout entrypoint without adding the host as a type dependency.
const integrationUrl = new URL('../integrations/quality-sgd/module.mjs', import.meta.url)
const { isoglossModule } = await import(integrationUrl.href)

const context = (text: unknown) => ({
  artifact: { id: 'proposal', digest: 'fixture-content', data: { text } },
  environmentDigest: 'fixture-audience',
  signal: new AbortController().signal,
  available: { schemas: ['quality-sgd.text@1'], capabilities: ['audience-lexicon'] },
})

describe('external Quality-SGD module', () => {
  it('counts real Isogloss first-use tokens and numbers, with addressed failures', async () => {
    const module = isoglossModule({ terms: ['Quadrature'], cap: 1, foldWords: 2 })
    const result = await module.assertions[0].evaluate(context('Quadrature 12.\n\nQuadrature 12.'))
    expect(result.status).toBe('fail')
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0].address).toBe('text/fold/0')
    expect(result.findings[0].message).toContain('2 counted text quanta exceeds 1')
    expect(result.loss).toEqual({ lower: 1, upper: 1, unit: 'overloaded-text-folds' })
    expect(result.actualCost).toEqual({ evaluations: 1 })
    expect(result.evidence[0]).toContain(module.assertions[0].contract.evaluatorDigest)
  })

  it('reports the narrow deterministic pass and its card limitations', async () => {
    const module = isoglossModule({ terms: [], cap: 0, foldWords: 180 })
    const result = await module.assertions[0].evaluate(context('Explain the decision clearly.'))
    expect(result.status).toBe('pass')
    expect(result.findings).toEqual([])
    expect(module.assertions[0].card).toMatchObject({
      id: 'isogloss.text-folds',
      path: ['communication', 'legibility'],
      evidenceKind: 'deterministic',
      input: { schemas: ['quality-sgd.text@1'] },
      calibration: { status: 'not-applicable' },
    })
    expect(module.assertions[0].card.doesNotGuarantee.join(' ')).toContain('semantic fidelity')
  })

  it('snapshots configuration and cost, and versions meaningful policy changes', async () => {
    const config = { terms: ['Quadrature'], cap: 0, foldWords: 180 }
    const cost = { evaluations: 1 }
    const original = isoglossModule(config, cost)
    const equivalent = isoglossModule({ ...config, terms: ['quadrature', 'QUADRATURE'] })
    expect(original.version).toBe(equivalent.version)
    config.terms.length = 0
    config.cap = 20
    cost.evaluations = 9
    const result = await original.assertions[0].evaluate(context('Quadrature'))
    expect(result.status).toBe('fail')
    expect(result.actualCost).toEqual({ evaluations: 1 })
    expect(isoglossModule(config, cost).version).not.toBe(original.version)
    expect(isoglossModule({ terms: ['quadrature'], cap: 1, foldWords: 180 }).version).not.toBe(original.version)
    expect(isoglossModule({ terms: ['quadrature'], cap: 0, foldWords: 180, audienceId: 'new-reader' }).assertions[0].contract.evaluatorDigest)
      .not.toBe(original.assertions[0].contract.evaluatorDigest)
    expect(original.assertions[0].contract.configuration.cap).toBe(0)
    expect(() => { original.assertions[0].contract.configuration.cap = 99 }).toThrow()
  })

  it.each([
    { schemas: [], capabilities: ['audience-lexicon'] },
    { schemas: ['quality-sgd.text@2'], capabilities: ['audience-lexicon'] },
    { schemas: ['quality-sgd.text@1'], capabilities: [] },
  ])('requires the exact executable schema and capability for direct invocation %j', async available => {
    const assertion = isoglossModule({ terms: [], cap: 0, foldWords: 180 }).assertions[0]
    await expect(assertion.evaluate({ ...context('A text.'), available })).rejects.toThrow('input contract unavailable')
  })

  it('binds evidence to the actual text even when two reports have identical counts', async () => {
    const assertion = isoglossModule({ terms: [], cap: 0, foldWords: 180 }).assertions[0]
    const first = await assertion.evaluate(context('One text.'))
    const second = await assertion.evaluate(context('Two text.'))
    expect(first.evidence).not.toEqual(second.evidence)
  })

  it.each([undefined, 42, '', ' \n\n '])('rejects unmeasurable text %j', async (text) => {
    const assertion = isoglossModule({ terms: [], cap: 0, foldWords: 180 }).assertions[0]
    await expect(assertion.evaluate(context(text))).rejects.toThrow()
  })

  it.each([
    { terms: ['two words'], cap: 1, foldWords: 180 },
    { terms: [3], cap: 1, foldWords: 180 },
    { terms: [], cap: -1, foldWords: 180 },
    { terms: [], cap: 1, foldWords: 0 },
    { terms: [], cap: 1.5, foldWords: 180 },
  ])('rejects invalid configuration %j', (config) => {
    expect(() => isoglossModule(config)).toThrow()
  })

  it.each([{ evaluations: -1 }, { evaluations: Infinity }, { ' ': 1 }])('rejects invalid cost %j', (cost) => {
    expect(() => isoglossModule({ terms: [], cap: 1, foldWords: 180 }, cost)).toThrow()
  })

  it('observes cancellation before doing the measurement', async () => {
    const controller = new AbortController()
    controller.abort()
    const assertion = isoglossModule({ terms: [], cap: 1, foldWords: 180 }).assertions[0]
    await expect(assertion.evaluate({ ...context('A decision.'), signal: controller.signal })).rejects.toThrow()
  })
})
