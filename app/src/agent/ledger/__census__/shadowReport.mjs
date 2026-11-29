// M1 PR1 · THE SHADOW REPORT (S9) — aggregates the per-file census JSON a shadow run writes (UCT_TEST_LEDGER=shadow,
// UCT_TEST_LEDGER_OUT=<dir>; shadowSetup.js). Content-free in, content-free out.
//   node src/agent/ledger/__census__/shadowReport.mjs <dir> [--json]
import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2]
if (!dir) { console.error('usage: shadowReport.mjs <dir> [--json]'); process.exit(2) }
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
const R = { files: files.length, tests: 0, rows: 0, steps: 0, orphans: 0, afterAbandon: 0, abandonedRows: 0, orphanKinds: {}, unattributedInRows: 0, unmapped: 0, openAtEnd: 0, schemaProblems: 0,
  annotateDropped: 0, entries: {}, paths: {}, outcomes: {}, causes: {}, spanSources: {}, unaccounted: 0, unaccountedByEntry: {}, waiting: 0, final: {}, late: 0,
  rowsWithTargets: 0, filesWithOrphans: [], us: [] }
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n }
for (const f of files) {
  R.tests += f.tests; R.orphans += f.orphans; R.afterAbandon += f.afterAbandon || 0; R.abandonedRows += f.abandonedRows || 0; R.unmapped += f.unmapped; R.openAtEnd += f.openAtEnd; R.schemaProblems += f.schemaProblems
  R.annotateDropped += f.annotateDropped || 0
  if (f.orphans) R.filesWithOrphans.push(`${f.file}:${f.orphans}`)
  for (const [k, n] of Object.entries(f.orphanKinds || {})) inc(R.orphanKinds, k, n)
  R.us.push(...(f.timingsUs || []))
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
// T1 / T3 (PR2a's per-step target check) is a STUB in PR1: no row is judged. The hit / false-hit rates are measured by the
// same report once PR2a's checkTargets records its verdicts (S9: before any part enforces).
R.T1 = { judged: 0, hits: 0, falseHitsOnIdeal: 0, note: 'PR2a stub in PR1: not judged' }
R.T3 = { judged: 0, hits: 0, note: 'PR2a stub in PR1: not judged' }
const ALL_PATHS = ['fast', 'model', 'card', 'followup', 'approved', 'local', 'undo', 'error']
R.pathsMissing = ALL_PATHS.filter(p => !R.paths[p])
if (process.argv.includes('--json')) console.log(JSON.stringify(R, null, 2))
else {
  console.log(`M1 shadow report — ${R.files} files, ${R.tests} tests, ${R.rows} rows, ${R.steps} steps`)
  console.log(`  ORPHANS (unexplained events; the gate for any 'on' is 0) ${R.orphans} ${JSON.stringify(R.orphanKinds)}`)
  console.log(`  abandoned rows (an owner unmounted mid-turn: closed refused/abandoned) ${R.abandonedRows} · their events after the row was dropped ${R.afterAbandon} · in-row unattributed ${R.unattributedInRows} · rows open at test end ${R.openAtEnd} · schema problems ${R.schemaProblems} · unmapped kinds ${R.unmapped}`)
  console.log(`  unaccounted steps ${R.unaccounted} (${JSON.stringify(R.unaccountedByEntry)}) · accounted ${R.accountedRate} · waiting ${R.waiting} · late events ${R.late}`)
  console.log(`  outcomes ${JSON.stringify(R.outcomes)} · final ${JSON.stringify(R.final)}`)
  console.log(`  entries ${JSON.stringify(R.entries)} · paths ${JSON.stringify(R.paths)} · paths never seen ${JSON.stringify(R.pathsMissing)}`)
  console.log(`  span sources ${JSON.stringify(R.spanSources)}`)
  console.log(`  T1 hit / false-hit on ideal: ${R.T1.note} · T3: ${R.T3.note}`)
  console.log(`  ledger µs per row: p50 ${R.ledgerUs.p50} · p95 ${R.ledgerUs.p95} · max ${R.ledgerUs.max} (${R.ledgerUs.rows} rows)`)
  if (R.filesWithOrphans.length) console.log(`  files with orphans: ${R.filesWithOrphans.slice(0, 20).join(', ')}`)
}
