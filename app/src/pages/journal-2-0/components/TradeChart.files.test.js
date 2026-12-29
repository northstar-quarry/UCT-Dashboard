// Which files a trade's page, a position's page and the Journal itself load (2026-12-29, the Journal's first-load budget: docs/test-data/phone-perf-budgets.json
// `/journal`). The build puts files in one chunk when the same pages load them: the ticker popup and chart/pane/ReadyChartPane.jsx are one, in the Journal's
// first load. A page that reached only the second would cut it in two: +650 B there, measured. An AST walk, as pages/charts/chartsFirstLoad.lazy.test.js.
// Mutation proof: TradeChart.jsx importing ReadyChartPane -> F1 red; the popup's import taken out of rowsAheadEars.jsx -> F2 red.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.resolve(__dirname, '../../..')
const EXT = ['.js', '.jsx', '.mjs']
const P = Parser.extend(jsx())
const WRAPPER = 'components/chart/pane/ReadyChartPane.jsx', POPUP = 'components/TickerPopup.jsx', J = 'pages/journal-2-0/'
const abs = (rel) => path.join(SRC, rel)
const seen = new Map()   // (file -> what it imports: the walks share most of their files)
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), spec)
  return [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, `index${e}`))].find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null
}
function importsOf(file) {
  if (!EXT.includes(path.extname(file))) return []
  if (!seen.has(file)) {
    const body = P.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }).body
    seen.set(file, body.filter((n) => /^(Import|ExportNamed|ExportAll)Declaration$/.test(n.type) && n.source).map((n) => resolve(file, n.source.value)).filter(Boolean))
  }
  return seen.get(file)
}
function closure(rel) {
  const from = new Map([[abs(rel), null]]), q = [abs(rel)]
  while (q.length) { const f = q.shift(); for (const t of importsOf(f)) if (!from.has(t)) { from.set(t, f); q.push(t) } }
  return from
}
const wayTo = (from, rel) => { const way = []; for (let x = abs(rel); x; x = from.get(x)) way.unshift(path.relative(SRC, x).split(path.sep).join('/')); return way.join(' -> ') }

describe("the files the Journal's chart comes with", () => {
  it.each([`${J}components/trade/TradeDetailPage.jsx`, `${J}components/position/PositionDetailPage.jsx`])('F1 %s loads neither the wrapper nor the popup', (page) => {
    const files = closure(page)
    expect(files.has(abs(`${J}components/TradeChart.jsx`)), 'NON-VACUITY: the walk reached the chart').toBe(true)
    expect([WRAPPER, POPUP].filter((f) => files.has(abs(f))).map((f) => wayTo(files, f))).toEqual([])
  }, 60_000)
  it.each([`${J}JournalTwoRoot.jsx`, 'components/chart/rowsAheadEars.jsx', 'pages/DarkPool.jsx'])('F2 %s has the wrapper, and the popup with it', (page) => {
    const files = closure(page)
    expect([WRAPPER, POPUP].filter((f) => !files.has(abs(f)))).toEqual([])
  }, 60_000)
})
