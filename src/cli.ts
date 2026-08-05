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
import { openAiEmbedder } from './embeddings/embedder.js'
import { sweepCollisions } from './embeddings/collision.js'
import { directRephrase, type DirectMode } from './baselines/direct.js'
import { audienceFromCorpus } from './audience/fromCorpus.js'
import { frontierPresets, type FrontierPoint, type FrontierPreset } from './frontier/frontier.js'
import { loadAmbientBaseline, loadPreset, loadAudienceFile, presetIds, type PresetId, type BaselineSource } from './node.js'

const arg = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag)
  if (i === -1 || i + 1 >= process.argv.length) return undefined
  return process.argv[i + 1]
}

const usage: () => never = () => {
  console.error(
    [
      'usage:',
      '  isogloss plan <file> --audience <preset|path> [--frontier <point>] [--json]',
      '  isogloss shift <file> --audience <preset|path> --takeaway "<intended takeaway>" [--frontier <point>]',
      '  isogloss direct <file> --audience <preset|path> --mode basic|advanced [--takeaway "..."]',
      '  isogloss audience-from-corpus <file> [<file>...] --id <id> --out <audience.json> [--hint "..."]',
      '  isogloss collide <term> [<term>...] --registers "<register A>,<register B>" [--style minimal|described]',
      '',
      `presets: ${presetIds.join(', ')}`,
      'flags: --baseline wordfreq|norvig (default wordfreq: 2021-frozen human-English blend)',
      `       --frontier ${Object.keys(frontierPresets).join('|')} or a number in [0,1] (default balanced)`,
      'env: ISOGLOSS_PRODUCER / ISOGLOSS_JUDGES (provider:model), ISOGLOSS_EMBEDDER (openai:<model>)',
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

/** Positional args after the command, up to the first --flag. */
const positionals = (): string[] => {
  const out: string[] = []
  for (const a of process.argv.slice(3)) {
    if (a.startsWith('--')) break
    out.push(a)
  }
  return out
}

const producerFromEnv = (): JsonLlm => {
  const spec = process.env['ISOGLOSS_PRODUCER']
  if (spec === undefined) throw new Error('set ISOGLOSS_PRODUCER (provider:model)')
  return llmFromSpec(spec)
}

const embedderFromEnv = () => {
  const spec = process.env['ISOGLOSS_EMBEDDER']
  if (spec === undefined) throw new Error('set ISOGLOSS_EMBEDDER (openai:<model>)')
  const [provider, ...rest] = spec.split(':')
  if (provider !== 'openai') throw new Error(`unknown embedder provider in "${spec}"`)
  const apiKey = process.env['OPENAI_API_KEY']
  if (apiKey === undefined) throw new Error('OPENAI_API_KEY not set')
  return openAiEmbedder({ apiKey, model: rest.join(':') })
}

const baselineFromArgs = (): { source: BaselineSource } => {
  const b = arg('--baseline') ?? 'wordfreq'
  if (b !== 'wordfreq' && b !== 'norvig') usage()
  return { source: b }
}

const main = async (): Promise<void> => {
  const [, , command, file] = process.argv
  if (command === undefined) usage()

  if (command === 'collide') {
    const terms = positionals()
    const registers = arg('--registers')
    if (terms.length === 0 || registers === undefined) usage()
    const [registerA, registerB] = registers.split(',').map((s) => s.trim())
    if (registerA === undefined || registerB === undefined || registerB === '') usage()
    const styleArg = arg('--style') ?? 'minimal'
    if (styleArg !== 'minimal' && styleArg !== 'described') usage()
    const sweep = await sweepCollisions(embedderFromEnv(), terms, { registerA, registerB }, { style: styleArg })
    console.log(
      `registers: "${registerA}" vs "${registerB}"  (anchors: cross d=${sweep.anchorMeans.crossRegister.toFixed(4)}±${sweep.anchorStds.crossRegister.toFixed(4)}, DiD d=${sweep.anchorMeans.didDistance.toFixed(4)}±${sweep.anchorStds.didDistance.toFixed(4)})`,
    )
    // Verdict keys on cross-register distance - the statistic that survived
    // the n=64 matched-block calibration. DiD is printed as a diagnostic only
    // (it failed the same gate; see bench/results/calibration-blocks.json).
    for (const s of [...sweep.scores].sort((a, b) => b.zCrossRegister - a.zCrossRegister)) {
      const verdict = s.zCrossRegister >= 2 ? 'COLLISION?' : s.zCrossRegister <= 0.5 ? 'stable' : 'ambiguous'
      console.log(
        `  ${s.term.padEnd(28)} cross=${s.crossRegister.toFixed(4)} (z=${s.zCrossRegister.toFixed(2)})  1st-order A/B=${s.firstOrderA.toFixed(3)}/${s.firstOrderB.toFixed(3)}  DiD(diagnostic)=${s.didDistance.toFixed(4)} (z=${s.zDid.toFixed(2)})  ${verdict}`,
      )
    }
    return
  }

  if (command === 'audience-from-corpus') {
    const files = positionals()
    const id = arg('--id')
    const out = arg('--out')
    if (files.length === 0 || id === undefined || out === undefined) usage()
    const hint = arg('--hint')
    const texts = await Promise.all(files.map((f) => readFile(f, 'utf8')))
    const ambient = await loadAmbientBaseline(baselineFromArgs())
    const result = await audienceFromCorpus(producerFromEnv(), {
      id,
      texts,
      ambient,
      ...(hint === undefined ? {} : { hint }),
    })
    await writeFile(out, JSON.stringify(result.audience, null, 2), 'utf8')
    await writeFile(`${out}.table.json`, JSON.stringify(result.table, null, 2), 'utf8')
    console.log(`audience "${result.audience.name}" -> ${out} (+ .table.json lexicon)`)
    console.log(`distinctive vocabulary (top 15): ${result.distinctive.slice(0, 15).map((d) => d.term).join(', ')}`)
    return
  }

  if (file === undefined) usage()
  const audienceSpec = arg('--audience')
  if (audienceSpec === undefined) usage()
  const audience = await loadAudience(audienceSpec)
  const ambient = await loadAmbientBaseline(baselineFromArgs())
  const text = await readFile(file, 'utf8')

  // --frontier <preset|0..1>: operating point on the fidelity-legibility
  // frontier (verbatim/conservative/balanced/native/immersive).
  const frontierArg = arg('--frontier')
  const frontier: FrontierPoint =
    frontierArg === undefined
      ? 'balanced'
      : frontierArg in frontierPresets
        ? (frontierArg as FrontierPreset)
        : Number(frontierArg)

  if (command === 'direct') {
    const modeArg = arg('--mode')
    if (modeArg !== 'basic' && modeArg !== 'advanced') usage()
    const mode: DirectMode = modeArg
    const takeaway = arg('--takeaway')
    const result = await directRephrase(producerFromEnv(), text, audience, {
      mode,
      ...(takeaway === undefined ? {} : { intendedTakeaway: takeaway }),
    })
    console.log(result.rephrased)
    const delta = legibilityDelta(text, result.rephrased, audience, ambient)
    console.log('')
    console.log(`legibility improved: ${delta.improved ? 'YES' : 'NO'} (flagged ${delta.before.flaggedTerms} -> ${delta.after.flaggedTerms}, collisions ${delta.before.collisionTerms} -> ${delta.after.collisionTerms})`)
    console.log('note: direct mode has no fidelity gate; nothing checked that the takeaway survived.')
    return
  }

  if (command === 'plan') {
    const plan = buildPlan(text, audience, ambient, { frontier })
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(plan, null, 2))
      return
    }
    console.log(`audience: ${audience.name}  frontier: ${plan.frontier}`)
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

    const plan = buildPlan(text, audience, ambient, { frontier })
    console.log(`plan: ${plan.findings.length} findings, ${plan.overloadedFolds} overloaded folds, frontier ${plan.frontier}`)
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
