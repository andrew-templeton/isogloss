#!/usr/bin/env node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { startReaderStudyServer } from '../../dist/study/server.js'
import { renderStagedReaderGame } from './reader-server-html.mjs'

const [runDirectory, suppliedPort] = process.argv.slice(2)
if (!runDirectory) throw new Error('Usage: node tools/studies/serve-reader.mjs <registered-run-directory> [port]')
const port = suppliedPort === undefined ? 0 : Number(suppliedPort)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port must be an integer from 0 through 65535')
let trustedPresentationDigests
try { trustedPresentationDigests = JSON.parse(await readFile(join(runDirectory, 'private', 'trusted-presentations.json'), 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error }
const running = await startReaderStudyServer({ runDirectory, html: renderStagedReaderGame(), port,
  ...(trustedPresentationDigests ? { trustedPresentationDigests } : {}) })
console.log('Staged reader server: one unique URL per participant; keep these bearer URLs with the assigned reader.')
for (const file of (await readdir(join(runDirectory, 'public'))).filter(f => /^[a-f0-9-]+\.json$/.test(f)))
  console.log(`${running.baseUrl}/reader/${file.slice(0, -5)}`)
console.log('Only loopback is served. Responses and answer keys stay in the operator run directory. Press Ctrl+C to stop.')
let closing = false
const stop = () => { if (!closing) { closing = true; void running.close().then(() => process.exit(0), error => { console.error(error.message); process.exit(1) }) } }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
