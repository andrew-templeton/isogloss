#!/usr/bin/env node
/**
 * isogloss CLI.
 *
 *   isogloss plan <file> --audience <preset|path> [--json]
 *   isogloss shift <file> --audience <preset|path> --takeaway "<intended takeaway>"
 *
 * `plan` is pure and free (no API calls). `shift` runs the full loop:
 * plan -> rephrase (producer) -> blinded equivalence judges -> legibility
 * delta, and requires provider API keys via environment:
 *
 *   ISOGLOSS_PRODUCER   provider:model  e.g. anthropic:claude-opus-4-8
 *   ISOGLOSS_JUDGES     comma-separated provider:model list, judges should
 *                       differ in provider from the producer
 *   OPENAI_API_KEY / ANTHROPIC_API_KEY as needed
 *
 * Every stage writes a JSON sidecar next to the input (<file>.isogloss.json)
 * so runs are resumable and auditable.
 */

import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { buildPlan } from './plan/plan.js'
import { rephrase, scanBanned } from './rephrase/rephrase.js'
import { verifyEquivalence } from './verify/equivalence.js'
import { legibilityDelta } from './verify/legibility.js'
import { openAiLlm, anthropicLlm, type JsonLlm } from './llm/adapter.js'
import { loadAmbientBaseline, loadPreset, loadAudienceFile, presetIds, type PresetId } from './node.js'

const arg = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag)
  if (i === -1 || i + 1 >= process.argv.length) return undefined
  return process.argv[i + 1]
}

const usage: () => never = () => {
  console.error(
    [
      'usage:',
      '  isogloss plan <file> --audience <preset|path> [--json]',
      '  isogloss shift <file> --audience <preset|path> --takeaway "<intended takeaway>"',
      '',
      `presets: ${presetIds.join(', ')}`,
    ].join('\n'),
  )
  process.exit(1)
}

const loadAudience = async (spec: string) =>
  (presetIds as readonly string[]).includes(spec)
    ? loadPreset(spec as PresetId)
    : loadAudienceFile(spec)

const llmFromSpec = (spec: string): JsonLlm => {
  const [provider, ...rest] = spec.split(':')
  const model = rest.join(':')
  if (provider === 'openai') {
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined) throw new Error('OPENAI_API_KEY not set')
    return openAiLlm({ apiKey, model })
  }
  if (provider === 'anthropic') {
    const apiKey = process.env['ANTHROPIC_API_KEY']
    if (apiKey === undefined) throw new Error('ANTHROPIC_API_KEY not set')
    return anthropicLlm({ apiKey, model })
  }
  throw new Error(`unknown provider in "${spec}" (use openai:<model> or anthropic:<model>)`)
}

const main = async (): Promise<void> => {
  const [, , command, file] = process.argv
  if (command === undefined || file === undefined) usage()

  const audienceSpec = arg('--audience')
  if (audienceSpec === undefined) usage()
  const audience = await loadAudience(audienceSpec)
  const ambient = await loadAmbientBaseline()
  const text = await readFile(file, 'utf8')

  if (command === 'plan') {
    const plan = buildPlan(text, audience, ambient)
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(plan, null, 2))
      return
    }
    console.log(`audience: ${audience.name}`)
    console.log(`flagged terms: ${plan.findings.length}  non-native token rate: ${(plan.nonNativeRate * 100).toFixed(2)}%`)
    console.log(`folds: ${plan.folds.length}  overloaded: ${plan.overloadedFolds}`)
    for (const f of plan.findings.slice(0, 40)) {
      const misread = f.misreadAs === undefined ? '' : `  misread-as: ${f.misreadAs}`
      console.log(`  [${f.standing}] "${f.term}" x${f.occurrences} -> ${f.treatment}${misread}`)
    }
    return
  }

  if (command === 'shift') {
    const takeaway = arg('--takeaway')
    if (takeaway === undefined) usage()
    const producerSpec = process.env['ISOGLOSS_PRODUCER']
    const judgeSpecs = process.env['ISOGLOSS_JUDGES']
    if (producerSpec === undefined || judgeSpecs === undefined) {
      throw new Error('set ISOGLOSS_PRODUCER and ISOGLOSS_JUDGES (provider:model[,provider:model])')
    }
    const producer = llmFromSpec(producerSpec)
    const judges = judgeSpecs.split(',').map((s) => llmFromSpec(s.trim()))
    const crossProvider = judges.some((j) => j.provider !== producer.provider)
    if (!crossProvider) {
      console.warn('WARNING: no judge differs in provider from the producer; same-family judges share the producer blind spots.')
    }

    const plan = buildPlan(text, audience, ambient)
    console.log(`plan: ${plan.findings.length} findings, ${plan.overloadedFolds} overloaded folds`)
    const result = await rephrase(producer, text, plan, audience, { intendedTakeaway: takeaway })
    const banned = scanBanned(result.rephrased, audience.bannedPhrases)
    const equivalence = await verifyEquivalence({
      candidateText: result.rephrased,
      intendedTakeaway: takeaway,
      personaCard: audience.personaCard,
      judges,
    })
    const delta = legibilityDelta(text, result.rephrased, audience, ambient)
    const sidecar = {
      audienceId: audience.id,
      producer: producer.id,
      judges: judges.map((j) => j.id),
      plan,
      result,
      bannedViolations: banned,
      equivalence,
      legibility: delta,
    }
    await writeFile(`${file}.isogloss.json`, JSON.stringify(sidecar, null, 2), 'utf8')
    console.log('')
    console.log(result.rephrased)
    console.log('')
    console.log(`fidelity (all judges affirm): ${equivalence.pass ? 'PASS' : 'FAIL'}`)
    for (const v of equivalence.verdicts) {
      console.log(`  ${v.judgeId}: ${v.carriesTakeaway ? 'affirms' : `DISSENT - ${v.drift}`}`)
    }
    console.log(`legibility improved: ${delta.improved ? 'YES' : 'NO'} (flagged ${delta.before.flaggedTerms} -> ${delta.after.flaggedTerms}, collisions ${delta.before.collisionTerms} -> ${delta.after.collisionTerms}, overloaded folds ${delta.before.overloadedFolds} -> ${delta.after.overloadedFolds})`)
    if (banned.length > 0) console.log(`banned phrases present: ${banned.join(', ')}`)
    console.log(`sidecar: ${file}.isogloss.json`)
    if (!equivalence.pass) process.exit(2)
    return
  }

  usage()
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
