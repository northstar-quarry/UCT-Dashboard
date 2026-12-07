// M1 PR1 · THE SHADOW REPORT (S9) — aggregates the per-file census JSON a shadow run writes (UCT_TEST_LEDGER=shadow,
// UCT_TEST_LEDGER_OUT=<dir>; shadowSetup.js). Content-free in, content-free out.
//   node src/agent/ledger/__census__/shadowReport.mjs <dir> [--json]
import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2]
if (!dir) { console.error('usage: shadowReport.mjs <dir> [--json]'); process.exit(2) }
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
const R = { files: files.length, tests: 0, rows: 0, steps: 0, orphans: 0, afterAbandon: 0, abandonedRows: 0, orphanKinds: {}, tc: { calls: 0, judged: 0, ok: 0, decline: 0, failed: 0, uncoveredWrite: 0, T1: {}, T2: {}, T3: {}, byPath: {} }, unattributedInRows: 0, unmapped: 0, openAtEnd: 0, schemaProblems: 0,
  annotateDropped: 0, entries: {}, paths: {}, outcomes: {}, causes: {}, spanSources: {}, unaccounted: 0, unaccountedByEntry: {}, waiting: 0, final: {}, late: 0,
  rowsWithTargets: 0, filesWithOrphans: [], us: [] }
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n }
for (const f of files) {
  R.tests += f.tests; R.orphans += f.orphans; R.afterAbandon += f.afterAbandon || 0; R.abandonedRows += f.abandonedRows || 0; R.unmapped += f.unmapped; R.openAtEnd += f.openAtEnd; R.schemaProblems += f.schemaProblems
  R.annotateDropped += f.annotateDropped || 0
  if (f.orphans) R.filesWithOrphans.push(`${f.file}:${f.orphans}`)
  for (const [k, n] of Object.entries(f.orphanKinds || {})) inc(R.orphanKinds, k, n)
  R.us.push(...(f.timingsUs || []))
  const tcs = f.targetChecks || {}
  for (const k of ['calls', 'judged', 'ok', 'decline', 'failed', 'uncoveredWrite']) R.tc[k] += tcs[k] || 0
  for (const k of ['T1', 'T2', 'T3', 'byPath']) for (const [v, n] of Object.entries(tcs[k] || {})) R.tc[k][v] = (R.tc[k][v] || 0) + n
  for (const r of f.rows) {
    R.rows += 1; inc(R.entries, r.entry); inc(R.final, r.final?.outcome || 'none')
    R.unattributedInRows += r.census.unattributed; R.late += r.census.late
    for (const p of r.paths) inc(R.paths, p)
    for (const s of r.steps) {
      R.steps += 1; inc(R.spanSources, s.spanSource)
      if (s.targets?.length) R.rowsWithTargets += 1
      if (s.status === 'waiting') R.waiting += 1
      if (s.outcome) { inc(R.outcomes, s.outcome.outcome); inc(R.causes, `${s.outcome.outcome}/${s.outcome.cause}`) } else { R.unaccounted += 1; inc(R.unaccountedByEntry, r.entry) }
    }
  }
}
const us = R.us.sort((a, b) => a - b)
const q = (p) => us[Math.min(us.length - 1, Math.floor(p * us.length))] ?? 0
R.ledgerUs = { rows: us.length, p50: q(0.5), p95: q(0.95), max: us[us.length - 1] ?? 0 }
delete R.us
R.unattributed = R.orphans + R.unattributedInRows
R.accountedRate = R.steps ? +(1 - R.unaccounted / R.steps).toFixed(4) : null
R.notPlanned = R.causes['unsupported/not-planned'] || 0
R.partialPlanned = R.causes['unsupported/partial-planned'] || 0
// (PR2a) the per-step target check, measured in shadow (S9: before any part enforces). Hit rate = checks with a T1 (or T3)
// verdict / checks judged. The FALSE-hit rate on ideal rows is measured where the ideal plan is known — the generated rows
// (ledger/__gen__/acceptanceC.test.jsx prints M1-ACCC lines); a corpus run cannot know which plan was ideal.
const sumOf = (o) => Object.values(o || {}).reduce((a, n) => a + n, 0)
const rate = (n) => (R.tc.judged ? +(n / R.tc.judged).toFixed(4) : null)
R.T1 = { judged: R.tc.judged, hits: sumOf(R.tc.T1), byVerdict: R.tc.T1, rate: rate(sumOf(R.tc.T1)) }
R.T2 = { judged: R.tc.judged, hits: sumOf(R.tc.T2), byVerdict: R.tc.T2, rate: rate(sumOf(R.tc.T2)) }
R.T3 = { judged: R.tc.judged, hits: sumOf(R.tc.T3), byVerdict: R.tc.T3, rate: rate(sumOf(R.tc.T3)) }
const ALL_PATHS = ['fast', 'model', 'card', 'followup', 'approved', 'local', 'undo', 'error']
R.pathsMissing = ALL_PATHS.filter(p => !R.paths[p])
if (process.argv.includes('--json')) console.log(JSON.stringify(R, null, 2))
else {
  console.log(`M1 shadow report — ${R.files} files, ${R.tests} tests, ${R.rows} rows, ${R.steps} steps`)
  console.log(`  ORPHANS (unexplained events; the gate for any 'on' is 0) ${R.orphans} ${JSON.stringify(R.orphanKinds)}`)
  console.log(`  abandoned rows (an owner unmounted mid-turn: closed refused/abandoned) ${R.abandonedRows} · their events after the row was dropped ${R.afterAbandon} · in-row unattributed ${R.unattributedInRows} · rows open at test end ${R.openAtEnd} · schema problems ${R.schemaProblems} · unmapped kinds ${R.unmapped}`)
  console.log(`  unaccounted steps ${R.unaccounted} (${JSON.stringify(R.unaccountedByEntry)}) · accounted ${R.accountedRate} · waiting ${R.waiting} · late events ${R.late}`)
  console.log(`  outcomes ${JSON.stringify(R.outcomes)} · final ${JSON.stringify(R.final)}`)
  // PR-A (AUDIT-2): counted NOT done in the rate above; the server cannot tell an already-satisfied request from an omission
  console.log(`  not-planned (a plan with no op left; counted not done) ${R.notPlanned} · accounted ${R.accountedRate}`)
  // PR-B (AUDIT-1): its own count, never inside the generic unsupported bucket
  console.log(`  partial-planned (fewer changes planned than the planner declared; counted not done) ${R.partialPlanned}`)
  console.log(`  entries ${JSON.stringify(R.entries)} · paths ${JSON.stringify(R.paths)} · paths never seen ${JSON.stringify(R.pathsMissing)}`)
  console.log(`  span sources ${JSON.stringify(R.spanSources)}`)
  console.log(`  target checks (PR2a, shadow): ${R.tc.calls} calls · ${R.tc.judged} judged · ok ${R.tc.ok} · instant declines ${R.tc.decline} · failed ${R.tc.failed} · uncovered write clauses ${R.tc.uncoveredWrite} · by path ${JSON.stringify(R.tc.byPath)}`)
  console.log(`  T1 ${R.T1.hits} (${JSON.stringify(R.T1.byVerdict)}, rate ${R.T1.rate}) · T2 ${R.T2.hits} (rate ${R.T2.rate}) · T3 ${R.T3.hits} (${JSON.stringify(R.T3.byVerdict)}, rate ${R.T3.rate}) · false hits on ideal rows: the generated rows (M1-ACCC)`)
  console.log(`  ledger µs per row: p50 ${R.ledgerUs.p50} · p95 ${R.ledgerUs.p95} · max ${R.ledgerUs.max} (${R.ledgerUs.rows} rows)`)
  if (R.filesWithOrphans.length) console.log(`  files with orphans: ${R.filesWithOrphans.slice(0, 20).join(', ')}`)
}
