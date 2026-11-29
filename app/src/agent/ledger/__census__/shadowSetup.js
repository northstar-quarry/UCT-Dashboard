// ── M1 PR1 · THE GENERATED ROUTE CENSUS OVER EVERY CORPUS (UCT_TEST_LEDGER=shadow; vite.config.js setupFiles) ─────────
//
// Runs the WHOLE suite with the ledger in shadow (the flag's test seam — no browser key, no server, nothing sent). The
// suite's own assertions are the transcript check: every transcript, record body and turn body a test pins must hold
// exactly as with the ledger off (the run's pass count is compared with the off run's). Per test file, the ledger's own
// census is written to UCT_TEST_LEDGER_OUT (one JSON per file; content-free: exported rows only):
//   rows, orphans (pushes / records with no row open), unmapped kinds, rows still open when a test ended, schema problems.
// tools/m1_shadow_report.mjs aggregates them into the shadow report (S9).
import { beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import { schemaProblems } from '../validate'

const out = globalThis.process?.env?.UCT_TEST_LEDGER_OUT || ''
const acc = { tests: 0, rows: [], timingsUs: [], annotateDropped: 0, orphans: 0, orphanKinds: {}, unmapped: 0, openAtEnd: 0, schemaProblems: 0, problemSamples: [] }

beforeEach(() => { _resetLedger(); _setLedgerTestMode(globalThis.process?.env?.UCT_TEST_LEDGER || 'shadow') })
afterEach((ctx) => {
  const c = ledgerCensus()
  acc.tests += 1
  acc.orphans += c.orphans
  for (const [k, n] of Object.entries(c.orphanKinds)) acc.orphanKinds[k] = (acc.orphanKinds[k] || 0) + n
  acc.unmapped += c.unmapped
  acc.annotateDropped += c.annotateDropped
  acc.timingsUs.push(...c.timings)
  if (c.open) acc.openAtEnd += 1
  for (const r of c.rows) {
    const p = schemaProblems(r)
    if (p.length) { acc.schemaProblems += 1; if (acc.problemSamples.length < 5) acc.problemSamples.push(p.slice(0, 3)) }
    acc.rows.push({ ...r, test: crypto.createHash('sha1').update(String(ctx?.task?.name || '')).digest('hex').slice(0, 10) })
  }
  _setLedgerTestMode(null)
})
afterAll(() => {
  if (!out) return
  try {
    fs.mkdirSync(out, { recursive: true })
    const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
    const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)
    fs.writeFileSync(path.join(out, `${id}.json`), JSON.stringify({ file: path.basename(file), ...acc }))
  } catch { /* the report is diagnostics; never fails a test */ }
})
