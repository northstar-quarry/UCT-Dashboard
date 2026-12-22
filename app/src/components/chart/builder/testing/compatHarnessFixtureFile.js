// app/src/components/chart/builder/testing/compatHarnessFixtureFile.js
//
// (2026-12-22) Under testing/: it imports vitest's `expect` and only the compat harness tests import it, so it is a test
// helper, and `screener/reachable.test.js` (which walks from App.jsx) counts testing/ as test infrastructure.
//
// ⛔ A TEST DOES NOT WRITE A TRACKED FILE. The compatibility harness fixtures (`compatHarness.level*Fixture.test.js`)
// used to write their result records, and one case of `tools/chart_parity_cases.json`, on EVERY run: when the builder's
// output moved (a guide's colour), every test run left the working tree modified, and nothing ever said the committed
// record was stale. A run now COMPARES what it builds with what is committed and fails when they differ.
//
// To record a deliberate change, run the fixture files once with UCT_WRITE_COMPAT_FIXTURES=1 and commit the result.
import fs from 'node:fs'
import { expect } from 'vitest'

export const WRITE_ENV = 'UCT_WRITE_COMPAT_FIXTURES'
const HOW = `the committed record is stale: run this file with ${WRITE_ENV}=1 and commit the change`
const writing = () => globalThis.process.env[WRITE_ENV] === '1'
/** What `value` reads back as from JSON (an `undefined` field is absent, as it is on disk). */
const asJson = (value) => JSON.parse(JSON.stringify(value))

/** The record at `absPath` IS `value`; written only when asked to. */
export function holdJsonFile(absPath, value) {
  if (writing()) { fs.writeFileSync(absPath, JSON.stringify(value, null, 2) + '\n', 'utf8'); return }
  expect(JSON.parse(fs.readFileSync(absPath, 'utf8')), `${absPath}: ${HOW}`).toEqual(asJson(value))
}

/** The case named `entry.name` in the cases file at `absPath` IS `entry`; replaced (or added) only when asked to. */
export function holdCaseInFile(absPath, entry) {
  const doc = JSON.parse(fs.readFileSync(absPath, 'utf8'))
  const cases = Array.isArray(doc) ? doc : doc.cases
  const idx = cases.findIndex((c) => c.name === entry.name)
  if (writing()) {
    if (idx >= 0) cases[idx] = entry
    else cases.push(entry)
    fs.writeFileSync(absPath, JSON.stringify(doc, null, 2) + '\n', 'utf8')
    return
  }
  expect(idx, `${absPath} has no case ${entry.name}: ${HOW}`).toBeGreaterThanOrEqual(0)
  expect(cases[idx], `${absPath}#${entry.name}: ${HOW}`).toEqual(asJson(entry))
}
