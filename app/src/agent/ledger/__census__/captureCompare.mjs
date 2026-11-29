// M1 PR1 · S1 — compare two capture runs (captureSetup.js): test by test, the hash of what it sent and showed.
//   node src/agent/ledger/__census__/captureCompare.mjs <base-dir> <branch-dir> [--show N]
// A test only in one run (a NEW test file of this PR, e.g. ledger/**) is listed apart, never counted as a difference.
import fs from 'node:fs'
import path from 'node:path'

const [a, b] = process.argv.slice(2)
const show = Number(process.argv[process.argv.indexOf('--show') + 1]) || 0
const load = (d) => Object.fromEntries(fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [j.file, j.tests] }))
const A = load(a), B = load(b)
let same = 0, diff = 0, posts = 0
const diffs = [], onlyA = [], onlyB = []
for (const f of Object.keys(A)) {
  if (!B[f]) { onlyA.push(f); continue }
  for (const t of Object.keys(A[f])) {
    posts += A[f][t].n
    if (!B[f][t]) { onlyA.push(`${f} > ${t}`); continue }
    if (A[f][t].h === B[f][t].h) same += 1
    else { diff += 1; diffs.push(`${f} > ${t}`) }
  }
}
for (const f of Object.keys(B)) if (!A[f]) onlyB.push(f)
console.log(`S1 capture: ${same + diff} tests compared, ${posts} Agent POST bodies, identical ${same}, DIFFERENT ${diff}; only in base ${onlyA.length}; only in branch ${onlyB.length} (${onlyB.join(', ')})`)
for (const d of diffs.slice(0, show || 30)) console.log(`  DIFF ${d}`)
for (const d of onlyA.slice(0, 10)) console.log(`  ONLY-BASE ${d}`)
