#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startReaderStudyServer } from '../../dist/study/server.js'
import { assessReaderStudy, studyDigest } from '../../dist/study/reader.js'
import { renderStagedReaderGame } from './reader-server-html.mjs'
import { bindRenderedPresentation } from './rendered-presentation.mjs'

const [registeredRun, fixturePath, playwrightPath, chromiumPath, outputDirectory] = process.argv.slice(2)
if (!outputDirectory) throw new Error('Usage: check-rendered-reader.mjs <registered-run> <fixture.mjs> <playwright/index.mjs> <chromium-executable> <new-output-directory>')
const read = async file => JSON.parse(await readFile(file, 'utf8'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const registration = await read(join(registeredRun, 'private', 'registration.json'))
assert.equal(registration.cases.length, 1)
assert.equal(registration.protocol.mode, 'exploratory')
const { fixtureHtml } = await import(pathToFileURL(resolve(fixturePath)).href)
for (const [arm, variant] of [['baseline', 'baseline'], ['candidate', 'improved']]) {
  const surface = registration.cases[0].presentation[arm]
  assert.equal(bindRenderedPresentation(fixtureHtml(variant), surface.template).htmlDigest, surface.htmlDigest, 'Fixture or bridge changed; create a new study registration before testing it')
}
const copy = await mkdtemp(join(tmpdir(), 'isogloss-rendered-browser-test-'))
for (const name of ['private', 'public', 'responses']) await mkdir(join(copy, name), { mode: 0o700 })
await writeFile(join(copy, '.gitignore'), '*\n', { mode: 0o600 })
for (const name of ['registration.json', 'trusted-presentations.json']) await copyFile(join(registeredRun, 'private', name), join(copy, 'private', name))
const packetFiles = (await readdir(join(registeredRun, 'public'))).filter(file => /^[a-f0-9-]+\.json$/.test(file)).slice(0, 2)
assert.equal(packetFiles.length, 2)
for (const file of packetFiles) {
  await copyFile(join(registeredRun, 'public', file), join(copy, 'public', file))
  await copyFile(join(registeredRun, 'private', file.replace('.json', '.key.json')), join(copy, 'private', file.replace('.json', '.key.json')))
}
await mkdir(outputDirectory, { recursive: false })
const trustedPresentationDigests = await read(join(copy, 'private', 'trusted-presentations.json'))
const running = await startReaderStudyServer({ runDirectory: copy, html: renderStagedReaderGame(), trustedPresentationDigests })
const { chromium } = await import(pathToFileURL(resolve(playwrightPath)).href)
const browser = await chromium.launch({ executablePath: resolve(chromiumPath), headless: true })
const comparisons = []; const networkAudit = []; const testSessions = []
const geometry = async target => target.evaluate(() => ({ viewport: { width: innerWidth, height: innerHeight, devicePixelRatio }, scrollY,
  documentHeight: document.documentElement.scrollHeight,
  elements: [...document.querySelectorAll('[data-qg-id]')].map(element => {
    const box = element.getBoundingClientRect(); const css = getComputedStyle(element)
    return { id: element.getAttribute('data-qg-id'), text: element.textContent.trim(), visible: box.width > 0 && box.height > 0,
      x: box.x, y: box.y, width: box.width, height: box.height, fontSize: css.fontSize, lineHeight: css.lineHeight }
  }) }))
try {
  for (const [index, condition] of [{ width: 1100, height: 760, input: 'keyboard' }, { width: 390, height: 844, input: 'touch' }].entries()) {
    const file = packetFiles[index]; const packet = await read(join(copy, 'public', file)); const key = await read(join(copy, 'private', file.replace('.json', '.key.json')))
    const trial = packet.trials[0]; const mapping = key.mappings[0]
    const context = await browser.newContext({ viewport: { width: condition.width, height: condition.height + 44 }, deviceScaleFactor: 1, hasTouch: condition.input === 'touch' })
    const page = await context.newPage(); const reference = await context.newPage()
    await reference.setViewportSize({ width: condition.width, height: condition.height })
    const bodies = []; const pendingBodies = []; const unexpectedRequests = []; const consoleMessages = []
    page.on('console', message => consoleMessages.push(message.text()))
    page.on('request', request => { if (!request.url().startsWith(running.baseUrl)) unexpectedRequests.push(request.url()) })
    page.on('response', response => {
      pendingBodies.push((async () => { const body = await response.text(); bodies.push({ url: response.url(), body }) })().catch(() => undefined))
    })
    await page.route(`**/api/reader/${packet.id}`, async route => {
      const request = route.request()
      if (request.method() !== 'POST') return route.continue()
      const body = request.postDataJSON()
      if (body.phase === 'intro') body.answer.kind = 'test'
      await route.continue({ postData: JSON.stringify(body) })
    })
    await page.goto(`${running.baseUrl}/reader/${packet.id}`)
    await page.getByLabel('Pseudonymous participant ID').fill(`AUTOMATED-RENDERED-${condition.input}`)
    await page.getByLabel('Relevant background:', { exact: false }).fill('Browser protocol/geometry test; no human observation')
    for (const requirement of packet.audience.eligibility) await page.getByLabel(requirement, { exact: true }).selectOption('yes')
    await page.getByLabel('Have you previously inspected', { exact: false }).selectOption('no')
    await page.getByRole('button', { name: 'Start first-exposure tasks' }).click()
    await page.getByRole('button', { name: 'Open assigned view', exact: true }).waitFor()
    const apiUrl = `${running.baseUrl}/api/reader/${packet.id}`
    const otherSide = trial.first === 'A' ? 'B' : 'A'
    assert.equal((await fetch(`${apiUrl}/presentation/${trial.id}/${otherSide}`)).status, 400)
    const firstState = await (await fetch(apiUrl)).json()
    assert(!JSON.stringify(firstState).includes(registration.cases[0].source))
    assert(!JSON.stringify(firstState).includes(trial.presentation[otherSide].htmlDigest))
    const openView = async label => {
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.locator('#presentation-view[data-ready="true"]').waitFor()
      const frame = page.frames().find(value => value.url().includes('/presentation/'))
      assert(frame); assert.equal(await frame.evaluate(() => origin), 'null')
      assert.deepEqual(await frame.evaluate(() => ({ width: innerWidth, height: innerHeight })), { width: condition.width, height: condition.height })
      return frame
    }
    const firstFrame = await openView('Open assigned view')
    await firstFrame.getByRole('heading', { name: 'Annual business case' }).waitFor()
    await Promise.all(pendingBodies)
    for (const { body } of bodies) {
      assert(!body.includes(registration.cases[0].source), 'Source reached first exposure')
      assert(!body.includes(trial.presentation[otherSide].htmlDigest), 'Other presentation reached first exposure')
      for (const secret of [registration.protocol.baseline.label, registration.protocol.candidate.label, 'sourceRationale', '"answer":']) assert(!body.includes(secret), `Private metadata leaked: ${secret}`)
    }
    await page.getByRole('button', { name: 'Return to questions', exact: true }).click()
    for (const task of trial.tasks) {
      if (task.kind === 'choice') await page.getByLabel(task.prompt, { exact: true }).selectOption('cannot-judge')
      else await page.getByLabel(task.prompt, { exact: false }).fill('cannot-judge')
    }
    await page.getByLabel('Mental effort:', { exact: false }).selectOption('4')
    await page.getByRole('button', { name: 'Save answers and continue', exact: true }).click()
    await page.getByRole('button', { name: 'Open A', exact: true }).waitFor()
    const preference = await (await fetch(apiUrl)).json()
    assert(!JSON.stringify(preference).includes(registration.cases[0].source))
    for (const side of ['A', 'B']) {
      const frame = await openView(`Open ${side}`)
      const variant = mapping[side] === 'baseline' ? 'baseline' : 'improved'
      await reference.setContent(fixtureHtml(variant), { waitUntil: 'load' })
      await reference.evaluate(() => document.fonts.ready)
      for (const state of ['closed', 'open']) {
        if (state === 'open') {
          for (const target of [frame, reference]) {
            const summary = target.locator('summary')
            if (condition.input === 'keyboard') { await summary.focus(); await summary.press('Enter') }
            else await summary.tap()
            assert.equal(await target.locator('details').evaluate(element => element.open), true)
            await target.evaluate(() => scrollTo(0, 0))
          }
        }
        await frame.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
        const inside = await geometry(frame); const standalone = await geometry(reference)
        assert.deepEqual(inside, standalone, 'Iframe geometry differs from full-page fixture at the same inner viewport')
        const stem = `${condition.input}-${variant}-${state}`
        const frameImage = await page.locator('#presentation-view iframe').screenshot({ path: join(outputDirectory, `${stem}-iframe.png`) })
        const fullImage = await reference.screenshot({ path: join(outputDirectory, `${stem}-full-page.png`) })
        if (variant === 'improved' && state === 'closed') await page.screenshot({ path: join(outputDirectory, `${condition.input}-player.png`) })
        comparisons.push({ variant, state, input: condition.input, innerViewport: inside.viewport, outerViewport: { width: condition.width, height: condition.height + 44 }, toolbarPixels: 44,
          geometryEqual: true, screenshotBytesEqual: frameImage.equals(fullImage), iframeScreenshotDigest: sha(frameImage), fullPageScreenshotDigest: sha(fullImage), geometry: inside,
          presentationDigest: trial.presentation[side].htmlDigest })
      }
      const action = frame.getByRole('button', { name: 'Request pilot review', exact: true })
      if (condition.input === 'keyboard') { await action.focus(); await action.press('Enter') } else await action.tap()
      assert.equal(await frame.locator('#confirmation').textContent(), 'Review requested')
      await page.getByRole('button', { name: 'Return to questions', exact: true }).click()
    }
    await page.getByLabel('Which version better supports', { exact: false }).selectOption('tie')
    await page.getByRole('button', { name: 'Save preference and inspect source', exact: true }).click()
    await page.getByRole('heading', { name: 'Source', exact: true }).waitFor()
    const fidelity = await (await fetch(apiUrl)).json()
    assert.equal(fidelity.trial.source, registration.cases[0].source)
    for (const select of await page.locator('select').all()) await select.selectOption('cannot-judge')
    await page.getByRole('button', { name: 'Save source checks and continue', exact: true }).click()
    await page.getByRole('link', { name: 'Download my response' }).waitFor()
    const response = await (await fetch(apiUrl + '/response')).json()
    assert.equal(response.participant.kind, 'test')
    assert.equal(response.presentationViews.length, 3)
    assert(response.presentationViews.every(view => view.viewport.width === condition.width && view.viewport.height === condition.height))
    assert(response.presentationViews.some(view => view.events.some(event => event.kind === 'toggle')))
    assert(response.presentationViews.some(view => view.events.some(event => event.kind === 'click' && event.target === 'approve')))
    await Promise.all(pendingBodies)
    assert.deepEqual(unexpectedRequests, [], 'Presentation made an out-of-server network request')
    for (const { body } of bodies) for (const secret of [registration.protocol.baseline.label, registration.protocol.candidate.label, 'sourceRationale', '"answer":']) assert(!body.includes(secret), `Private key metadata reached browser: ${secret}`)
    networkAudit.push({ input: condition.input, responseBodiesChecked: bodies.length, noPrivateKeys: true, firstOtherSurfaceWithheld: true, sourceWithheldUntilPreferenceRecorded: true,
      externalRequests: unexpectedRequests.length, consoleErrors: consoleMessages.filter(message => /error|refused/i.test(message)) })
    testSessions.push({ packet, answerKey: key, response })
    await context.close()
  }
  const assessment = assessReaderStudy(registration, testSessions, { priorAnalyses: 0, adaptedUsingTheseCases: true, independentParticipants: false,
    registrationRecordedBeforeCollection: true, labelsReviewedBeforeCollection: false })
  assert.equal(assessment.eligibleParticipants, 0)
  assert.equal((await readdir(join(registeredRun, 'responses'))).length, 0, 'Original prepared pilot changed')
  const runtimeComponents = Object.fromEntries(await Promise.all([
    '../../dist/study/server.js', '../../dist/study/reader.js', '../../dist/study/presentation.js',
    './reader-server-html.mjs', './rendered-presentation.mjs', './check-rendered-reader.mjs', '../../package-lock.json',
  ].map(async file => [file, sha(await readFile(new URL(file, import.meta.url)))])))
  const report = { kind: 'automated-rendered-reader-protocol-check', studyDigest: registration.digest, browser: browser.version(), node: process.version,
    runtimeEnvironment: { platform: process.platform, architecture: process.arch }, runtimeComponents, fixtureImplementationDigest: sha(await readFile(resolve(fixturePath))),
    measuredComparisons: comparisons, networkAudit, automatedActors: testSessions.length, eligibleHumanParticipants: assessment.eligibleParticipants,
    originalPreparedPilotResponses: 0,
    limitations: ['Browser actors are tests, not readers; no comprehension, preference superiority or human calibration is established.',
      'Iframe/full-page equivalence is measured only for these exact bytes, browser, two CSS viewports and closed/open states; other dimensions and browsers remain unverified.',
      'The 44px return toolbar sits outside the iframe. Matching the original 760/844px content heights requires 804/888px outer browser heights.',
      'Network checks cover actual requests in these trusted templates. The HTML API is not a generic sanitizer or a trust mechanism for arbitrary scripts.',
      'Viewport and interaction records are client assertions, not authenticated proof that a human attended to or understood the view.'] }
  await writeFile(join(outputDirectory, 'browser-validation.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ outputDirectory: resolve(outputDirectory), studyDigest: registration.digest, geometryComparisons: comparisons.length,
    geometryEqual: comparisons.every(value => value.geometryEqual), screenshotBytesEqual: comparisons.every(value => value.screenshotBytesEqual),
    humanParticipants: 0, originalPilotResponses: 0, testCopy: copy, reportDigest: studyDigest(report) }, null, 2))
} finally { await browser.close(); await running.close() }
