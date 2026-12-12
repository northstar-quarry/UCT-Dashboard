// ─── (2026-12-11, gallery anchored-vwap-earnings) A LATEST-ONLY READ STARTS LATE, IT IS NOT UNKNOWN BEFORE ITS POINT ─────
//
// `UCT_LATEST_EARNINGS_DAYS_SINCE` (EV-FRL-D0) holds ONE point, the latest report (catalogue period source
// `latest_report_day`); its disclosure says "every bar before that session holds no value". It was placed like any
// financial read, so the bars before its point were WITHHELD as unknown (`placeFinancial` 'before'), not `na`: `na(x)`
// was never true there, and `x[1]` on the first known bar was warm-up, so the anchor the catalogue describes
// (`not na(x) and na(x[1])`) never fired (0 values on all 1,499 AAPL bars). A latest-only read now places those bars
// as KNOWN `na`, as TradingView reads a series that starts late; every other financial read keeps 'before'.
import { describe, it, expect } from 'vitest'
import { FINANCIAL_KEY, placeFinancial, LATEST_ONLY_SERIES } from './pineFinancial'
import { resolveFormulaSymbols } from './otherSymbols'
import { interpret } from './ast/interpret.js'
import { parseFormula } from './ast/parse.js'
import fs from 'node:fs'
import path from 'node:path'

function weekdays(from, to) {
  const out = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const d = new Date(t)
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    out.push({ t: d.toISOString().slice(0, 10), o: 100, h: 101, l: 99, c: 100, v: 1000 })
  }
  return out
}
const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000
// the latest report: dated Tue 17 Feb 2026, known Wed 18 Feb
const REPORT = { publicAt: 1, knownFrom: '2026-02-18', periodEnd: '2026-02-17', v: day('2026-02-17'), method: 'direct', staleFrom: null }
const docWith = (fieldKey) => ({ status: 'available', symbol: 'AAPL', rev: '1', financial: {
  schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: { [fieldKey]: { state: 'ok', knownFrom: REPORT.knownFrom, points: [REPORT] } } } })
const BARS = weekdays('2026-01-05', '2026-03-06')
const at = (iso) => BARS.findIndex((b) => b.t === iso)

function run(ticker, fieldKey, formula) {
  const ast = parseFormula(formula)
  expect(ast.ok, JSON.stringify(ast)).toBe(true)
  const def = { id: 'u_frl', compute: { kind: 'ast', ast: ast.ast }, plots: [{ key: 'value', style: 'line' }],
    meta: { formulaDataReads: [ticker] } }
  const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, chartBars: BARS,
    secondary: new Map([[FINANCIAL_KEY, docWith(fieldKey)]]) }
  const r = resolveFormulaSymbols(def, ctx)
  expect(r.refused).toEqual([])
  return { series: r.symbols[ticker], col: interpret(ast.ast, BARS, undefined, undefined, undefined, { tf: 'D', symbols: r.symbols }) }
}

describe('a latest-only financial read: the bars before its one point are known na', () => {
  it('the catalogue names the field latest-only, and only it', () => {
    const text = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/engine/pineDataCatalog.json'), 'utf8')
    expect(text.split(`"${LATEST_ONLY_SERIES}"`).length - 1).toBe(1)
    const where = text.indexOf(`"${LATEST_ONLY_SERIES}"`)
    const owner = [...text.slice(0, where).matchAll(/"([A-Z_]+)": \{/g)].pop()[1]
    expect(owner).toBe('UCT_LATEST_EARNINGS_DAYS_SINCE')
  })

  it('⭐ EV-FRL-D0 covers every bar: na before the report, the days since it from its session on', () => {
    const X = "sym('EV-FRL-D0', close)"
    const { series } = run('EV-FRL-D0', 'UCT_LATEST_EARNINGS_DAYS_SINCE:D', X)
    expect(series.length).toBe(BARS.length)
    const i0 = at('2026-02-18')
    for (let i = 0; i < i0; i += 1) expect(Number.isNaN(series[i].c), BARS[i].t).toBe(true)
    expect(series[i0].c).toBe(1)                 // 18 Feb is one calendar day after 17 Feb
    expect(series[i0 + 1].c).toBe(2)
  })

  it('⭐ the catalogue\'s anchor `not na(x) and na(x[1])` fires exactly on the report\'s session', () => {
    const X = "sym('EV-FRL-D0', close)"
    const { col } = run('EV-FRL-D0', 'UCT_LATEST_EARNINGS_DAYS_SINCE:D', `not na(${X}) and na(${X}[1])`)
    const fired = BARS.filter((_, i) => col[i] === 1 || col[i] === true).map((b) => b.t)
    expect(fired).toEqual(['2026-02-18'])
    // and `na(x)` is true (a value, not withheld) on every bar before it
    const { col: isNa } = run('EV-FRL-D0', 'UCT_LATEST_EARNINGS_DAYS_SINCE:D', `na(${X})`)
    for (let i = 0; i < at('2026-02-18'); i += 1) expect(isNa[i] === 1 || isNa[i] === true, BARS[i].t).toBe(true)
  })

  it('⛔ CONTROL: a read that is NOT latest-only (EV-FRD-D0, the same single point) keeps its bars before it unknown', () => {
    const { series } = run('EV-FRD-D0', 'UCT_EARNINGS_DAYS_SINCE:D', "sym('EV-FRD-D0', close)")
    expect(series.length).toBe(BARS.length - at('2026-02-18'))
    expect(series[0].t).toBe('2026-02-18')
  })

  it('⛔ CONTROL: placeFinancial without the flag withholds the bars before the point (the defect)', () => {
    const placed = placeFinancial(false, { points: [REPORT] }, BARS, 'D')
    expect(placed.from).toBe(at('2026-02-18'))
    expect(placed.unknown && placed.unknown.why).toBe('before')
    const latest = placeFinancial(false, { points: [REPORT] }, BARS, 'D', { latestOnly: true })
    expect(latest.from).toBe(0)
    expect(latest.unknown).toBe(null)
  })
})
