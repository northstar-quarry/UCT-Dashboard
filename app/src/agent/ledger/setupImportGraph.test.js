// ⛔ The shadow census (ledger/__census__/census.config.mjs) runs every Agent test with setup files that IMPORT ledger modules
// (shadowSetup.js, accountingShadowSetup.js: `await import('../…')`) BEFORE each test file runs. A module a setup file loads is
// cached UNMOCKED: the test file's own vi.mock() of a component it also reaches can no longer apply. So nothing those setup
// imports reach statically may be a UI module (src/components, src/pages, any .jsx).
// Regression 12-01 (criterion F): accountingRun.js imported ./stepTargets.js → deixis → capabilities/indicatorEdits → … →
// components/StockChart.jsx; under the census the REAL StockChart rendered PatternSidePanel → useAuth outside AuthProvider
// (17 tests in 7 files failed under shadow only). Static imports only, read from the source — no module is loaded here.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '../..')
const EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '/index.js', '/index.jsx']
const resolve = (from, spec) => {
  if (!spec.startsWith('.')) return null
  const b = path.resolve(path.dirname(from), spec)
  for (const e of EXTS) { const p = b + e; if (fs.existsSync(p) && fs.statSync(p).isFile()) return p }
  return null
}
const STATIC = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g
const DYNAMIC = /await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g

/** The static import closure of `file` → { files, via } (via: file → the file that imported it first). */
export function importClosure(file) {
  const via = new Map([[file, null]])
  const q = [file]
  while (q.length) {
    const f = q.shift()
    let src = ''
    try { src = fs.readFileSync(f, 'utf8') } catch { continue }
    for (const m of src.matchAll(STATIC)) { const r = resolve(f, m[1] || m[2]); if (r && !via.has(r)) { via.set(r, f); q.push(r) } }
  }
  return via
}
const rel = (f) => path.relative(SRC, f).split(path.sep).join('/')
const isUi = (f) => /\.jsx$/.test(f) || /^(components|pages)\//.test(rel(f))
const chainTo = (via, f) => { const out = []; for (let x = f; x; x = via.get(x)) out.unshift(rel(x)); return out.join(' → ') }

const SETUPS = ['__census__/shadowSetup.js', '__census__/captureSetup.js', '__census__/accountingShadowSetup.js'].map(f => path.join(HERE, f))

describe('the shadow-census setup imports stay UI-free (they load before every test file\'s mocks)', () => {
  const targets = [...new Set(SETUPS.flatMap(s => [...fs.readFileSync(s, 'utf8').matchAll(DYNAMIC)].map(m => resolve(s, m[1])).filter(Boolean)))]
  it('the setup files import ledger modules (the rail reads them, so a new setup import is covered too)', () => {
    expect(targets.map(rel)).toEqual(expect.arrayContaining(['agent/ledger/accountingRun.js', 'agent/ledger/ledger.js', 'agent/ledger/flag.js']))
  })
  it('no module a census setup file imports reaches a component, a page or any .jsx through its static imports', () => {
    const bad = []
    for (const t of targets) {
      const via = importClosure(t)
      const ui = [...via.keys()].filter(isUi)
      if (ui.length) bad.push(`${rel(t)}: ${ui.length} UI modules, e.g. ${chainTo(via, ui.find(f => /StockChart\.jsx$/.test(f)) || ui[0])}`)
    }
    expect(bad).toEqual([])
  })
  // ⭐ (2026-12-22) THE CONTROL STARTS FROM A MODULE WHOSE JOB IS TO DRAW THE CHART, so it reaches StockChart.jsx for as long
  // as the product has a chart, and the walk is proved able to find the UI the real check must refuse: through a default
  // import, a relative path with no extension, and more than one hop (the member's pane → its memo → StockChart.jsx).
  // ⚰️ It started from stepTargets.js, the 12-01 regression's own chain, which reaches StockChart.jsx only through
  // authoring/model.js → BuilderSheet.jsx: a module cycle, and an accident of the builder's imports. Cutting that cycle (the
  // second half of #5894) ends the chain and turns such a control red although nothing it guards has broken, so the control
  // does not depend on it.
  it('self-test: the walk reaches StockChart.jsx from the modules that draw the chart, and calls it UI', () => {
    for (const [from, hops] of [['../../components/chart/pane/ChartPane.jsx', 3], ['../../pages/ChartRender.jsx', 2]]) {
      const via = importClosure(path.join(HERE, from))
      const chart = [...via.keys()].find(f => /^components\/StockChart\.jsx$/.test(rel(f)))
      expect(chart, from).toBeTruthy()
      expect(isUi(chart)).toBe(true)
      expect(chainTo(via, chart).split(' → ').length, chainTo(via, chart)).toBeGreaterThanOrEqual(hops)
    }
  })
})
