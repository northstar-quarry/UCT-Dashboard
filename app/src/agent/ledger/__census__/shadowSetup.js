// ── M1 PR1 · THE GENERATED ROUTE CENSUS OVER EVERY CORPUS (vite.config.js setupFiles: ALWAYS listed, SELF-GATING) ─────────
//
// A NO-OP unless UCT_TEST_LEDGER is set: nothing is imported, nothing registers, no hook runs (the CI rail reads setupFiles as
// literals, so this file is always listed — agent_ci_evidence.vitest_setup_files). With UCT_TEST_LEDGER=shadow it runs the
// WHOLE suite with the ledger in shadow (the flag's test seam — no browser key, no server, nothing sent). The suite's own
// assertions are the transcript check: every transcript, record body and turn body a test pins must hold exactly as with
// the ledger off. Per test file, the ledger's own census is written to UCT_TEST_LEDGER_OUT (one JSON per file;
// content-free: exported rows only): rows, orphans, unmapped kinds, rows still open when a test ended, schema problems.
// ledger/__census__/shadowReport.mjs aggregates them into the shadow report (S9).
const MODE = globalThis.process?.env?.UCT_TEST_LEDGER || ''

if (MODE) {
  const { beforeEach, afterEach, afterAll } = await import('vitest')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const crypto = await import('node:crypto')
  const { _setLedgerTestMode } = await import('../flag')
  const { ledgerCensus, _resetLedger } = await import('../ledger')
  const { schemaProblems } = await import('../validate')

  const out = globalThis.process?.env?.UCT_TEST_LEDGER_OUT || ''
  const acc = { tests: 0, rows: [], timingsUs: [], annotateDropped: 0, orphans: 0, afterAbandon: 0, abandonedRows: 0, orphanKinds: {}, targetChecks: { calls: 0, judged: 0, ok: 0, decline: 0, failed: 0, uncoveredWrite: 0, T1: {}, T2: {}, T3: {}, byPath: {} }, unmapped: 0, openAtEnd: 0, schemaProblems: 0, problemSamples: [] }

  // a test that ENDS while its turn still runs unmounts the panel (Testing Library's cleanup): the ledger closes that row as
  // ABANDONED (refused/abandoned), and what the turn still says lands on it as late events, or — once a reset dropped it — is
  // counted as afterAbandon (explained). An ORPHAN is only ever an event no owner can explain (AUDIT: 0 before any `on`).
  // (follow-up, AUDIT) a row still open is counted AFTER the test's unmount (Testing Library's cleanup runs after this file's
  // afterEach and fires H27 abandon): at the next test's beforeEach, before the reset — and once more after the last test.
  // A row still open THEN was never closed by anything (a real gap): openAtEnd counts exactly those.
  // (what happened between afterEach and the unmount — the abandon, its late events — is added here too, as a delta)
  let snap = null
  const countOpen = () => {
    const c = ledgerCensus()
    if (c.open) acc.openAtEnd += 1
    if (snap) {
      acc.orphans += c.orphans - snap.orphans
      acc.afterAbandon += c.afterAbandon - snap.afterAbandon
      acc.abandonedRows += c.abandonedRows - snap.abandonedRows
      for (const [k, n] of Object.entries(c.orphanKinds)) { const d = n - (snap.orphanKinds[k] || 0); if (d) acc.orphanKinds[k] = (acc.orphanKinds[k] || 0) + d }
    }
    snap = null
  }
  beforeEach(() => { countOpen(); _resetLedger(); _setLedgerTestMode(MODE) })
  afterEach((ctx) => {
    const c = ledgerCensus()
    acc.tests += 1
    acc.orphans += c.orphans
    acc.afterAbandon += c.afterAbandon
    acc.abandonedRows += c.abandonedRows
    for (const [k, n] of Object.entries(c.orphanKinds)) acc.orphanKinds[k] = (acc.orphanKinds[k] || 0) + n
    acc.unmapped += c.unmapped
    // (PR2a) the per-step target verdicts of this test, summed (what T1 / T2 / T3 WOULD do: `on` is unreachable)
    const tcs = c.targetChecks || {}
    for (const k of ['calls', 'judged', 'ok', 'decline', 'failed', 'uncoveredWrite']) acc.targetChecks[k] += tcs[k] || 0
    for (const k of ['T1', 'T2', 'T3', 'byPath']) for (const [v, n] of Object.entries(tcs[k] || {})) acc.targetChecks[k][v] = (acc.targetChecks[k][v] || 0) + n
    acc.annotateDropped += c.annotateDropped
    acc.timingsUs.push(...c.timings)
    for (const r of c.rows) {
      const p = schemaProblems(r)
      if (p.length) { acc.schemaProblems += 1; if (acc.problemSamples.length < 5) acc.problemSamples.push(p.slice(0, 3)) }
      acc.rows.push({ ...r, test: crypto.createHash('sha1').update(String(ctx?.task?.name || '')).digest('hex').slice(0, 10) })
    }
    snap = c
    _setLedgerTestMode(null)
  })
  afterAll(() => {
    countOpen()
    if (!out) return
    try {
      fs.mkdirSync(out, { recursive: true })
      const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
      const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)
      fs.writeFileSync(path.join(out, `${id}.json`), JSON.stringify({ file: path.basename(file), ...acc }))
    } catch { /* the report is diagnostics; never fails a test */ }
  })
}
