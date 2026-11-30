// M1 PR2a · REVERT-ALONE, from real runs (design §5 PR2a table): each mutation reverts ONE guard in the real source, runs the
// PR2a tests (≤ 3 files: the small lane), records which fail, and restores the file byte for byte. Run from app/:
//   node src/agent/ledger/__census__/revertAlonePR2a.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const ST = 'src/agent/ledger/stepTargets.js'
const MC = 'src/agent/multiChart.js'
const TESTS = ['src/agent/ledger/stepTargets.test.js', 'src/agent/ledger/__census__/screenTags.test.js', 'src/agent/ledger/__gen__/acceptanceC.test.jsx']
const MUTATIONS = [
  { guard: 'T1 (crossed / outside)', expect: 'the crossed-swap, rotate, click-agree, explicit-revert rows (stepTargets)', file: ST,
    from: '            if (other) crossed = true; else outside = true              // S8 (i): outside every step → at least a card\n', to: '            void other\n' },
  { guard: 'T2 (claimed vs quote)', expect: 'the items-lying rows (stepTargets T2)', file: ST,
    from: "        if (!g.size) hits.T2 = 'card'\n        else if (!g.has(cl.ref)) hits.T2 = hits.T2 === 'card' ? 'card' : 'ask'\n", to: '        void g\n' },
  { guard: 'T3 (unmapped multi-chart)', expect: 'the items-absent crossed rows (acceptance C crossed model rows; stepTargets T3)', file: ST,
    from: "    if (written.size >= 2 && untagged) hits.T3 = 'card'\n", to: '    void untagged\n' },
  { guard: 'inheritStep in screenChartGrid (screenGridOnly)', expect: 'the grid rows of the screen-tag census', file: MC,
    from: "  return { ops: [inheritStep({ ...chartGrid(symbols, [...tfs][0] || null, ['grid', 'columns', 'rows'].includes(layout) ? layout : null, fresh, rail), target }, ops)], corrected: true }",
    to: "  return { ops: [{ ...chartGrid(symbols, [...tfs][0] || null, ['grid', 'columns', 'rows'].includes(layout) ? layout : null, fresh, rail), target }], corrected: true }" },
]
const results = []
for (const m of MUTATIONS) {
  const orig = fs.readFileSync(m.file)
  const src = orig.toString('utf8').replace(/\r\n/g, '\n')
  if (src.split(m.from).length !== 2) { results.push({ guard: m.guard, error: 'anchor not found exactly once' }); continue }
  fs.writeFileSync(m.file, src.replace(m.from, m.to))
  let out = ''
  try { out = execSync(`npx vitest run ${TESTS.join(' ')} --maxWorkers=2 --no-cache`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }) } catch (e) { out = `${e.stdout || ''}${e.stderr || ''}` } finally { fs.writeFileSync(m.file, orig) }
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...plain.matchAll(/FAIL\s+(\S+)\s+>\s+(.+)$/gm)].map(x => `${x[1].split('/').pop()} > ${x[2].trim()}`)
  const byFile = {}
  for (const f of failed) { const k = f.split(' > ')[0]; byFile[k] = (byFile[k] || 0) + 1 }
  results.push({ guard: m.guard, expect: m.expect, byFile, sample: [...new Set(failed)].slice(0, 4) })
}
for (const r of results) console.log(`REVERT ${r.guard} → expect ${r.expect}\n   failed: ${r.error || (Object.keys(r.byFile).length ? JSON.stringify(r.byFile) : '(NOTHING — the guard is not covered)')}\n   e.g. ${(r.sample || []).join('\n        ')}`)
