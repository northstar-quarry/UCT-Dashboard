// ─── (2026-12-04, re-review of #3870, N1) THE DAYS-SINCE RULE, RUN ON THE CHART'S OWN ENGINE ─────────────────────────
//
// `data_catalogue.DAYS_SINCE_RULE` tells the model where an earnings read that counts calendar days since the report
// (EV-FRD-D0) marks a report: where it falls below the bar before (x < x[1]), or, for the first report in the
// history, where it is present, the bar before has none, and it is a few days at most (not na(x) and na(x[1]) and
// x <= 4). Without that limit a history that starts mid-quarter marks its FIRST bar (x[1] is always na there).
//
// Here the rule's own formula is evaluated by the formula interpreter on a chart whose history starts 49 days after a
// report, with the read placed by the same financial door the chart uses (`resolveFormulaSymbols`). The rule is
// spelled exactly as the model is told it; `tests/test_door_claims_match_build_dec4.py` holds the two in step.
import { describe, it, expect } from 'vitest'
import { FINANCIAL_KEY } from './pineFinancial'
import { resolveFormulaSymbols } from './otherSymbols'
import { interpret } from './ast/interpret.js'
import { parseFormula } from './ast/parse.js'

const X = "sym('EV-FRD-D0', close)"
// the rule, as DAYS_SINCE_RULE says it: x < x[1], or not na(x) and na(x[1]) and x <= 4
const RULE_FORMULA = `${X} < ${X}[1] or (not na(${X}) and na(${X}[1]) and ${X} <= 4)`

/** Weekday daily bars from `from` to `to` (ISO dates), inclusive. */
function weekdays(from, to) {
  const out = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const d = new Date(t)
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const iso = d.toISOString().slice(0, 10)
    out.push({ t: iso, o: 100, h: 101, l: 99, c: 100, v: 1000 })
  }
  return out
}
const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000
const P = (knownFrom, periodEnd, publicAt) => ({ publicAt, knownFrom, periodEnd, v: day(periodEnd), method: 'direct',
  staleFrom: null })
const doc = (symbol, points) => ({ status: 'available', symbol, rev: '1', financial: {
  schema: 'uct.pine-financial/v1', symbol, family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: { 'UCT_EARNINGS_DAYS_SINCE:D': { state: 'ok', knownFrom: points[0].knownFrom, points } } } })

function marks(bars, points) {
  const ast = parseFormula(RULE_FORMULA)
  expect(ast.ok, JSON.stringify(ast)).toBe(true)
  const def = { id: 'u_reaction', compute: { kind: 'ast', ast: ast.ast }, plots: [{ key: 'value', style: 'line' }],
    meta: { formulaDataReads: ['EV-FRD-D0'] } }
  const ctx = { tf: 'D', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, chartBars: bars,
    secondary: new Map([[FINANCIAL_KEY, doc('NVDA', points)]]) }
  const r = resolveFormulaSymbols(def, ctx)
  expect(r.refused).toEqual([])
  const col = interpret(ast.ast, bars, undefined, undefined, undefined, { tf: 'D', symbols: r.symbols })
  return bars.map((b, i) => [b.t, col[i] === 1 || col[i] === true])
}

describe('N1: the days-since rule on the engine, on a history that starts mid-quarter', () => {
  // reports dated Mon 15 Dec 2025 (known Tue 16 Dec) and Tue 17 Feb 2026 (known Wed 18 Feb)
  const REPORTS = [P('2025-12-16', '2025-12-15', 1), P('2026-02-18', '2026-02-17', 2)]

  it('⭐ the chart starts 49 days after a report: no mark on its first bar, one on the next report\'s session', () => {
    const bars = weekdays('2026-02-02', '2026-03-06')
    const got = marks(bars, REPORTS)
    expect(got[0]).toEqual(['2026-02-02', false])                      // ⛔ was marked without the size limit
    expect(got.filter(([, m]) => m).map(([t]) => t)).toEqual(['2026-02-18'])
  })

  it('⭐ the chart starts on the session a report is known: that first bar IS a report, and is marked', () => {
    const bars = weekdays('2026-02-18', '2026-03-06')
    expect(marks(bars, REPORTS).filter(([, m]) => m).map(([t]) => t)).toEqual(['2026-02-18'])
  })

  it('⛔ CONTROL: without the size limit the mid-quarter history marks its first bar', () => {
    const loose = `${X} < ${X}[1] or (not na(${X}) and na(${X}[1]))`
    const ast = parseFormula(loose)
    const bars = weekdays('2026-02-02', '2026-03-06')
    const ctx = { tf: 'D', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, chartBars: bars,
      secondary: new Map([[FINANCIAL_KEY, doc('NVDA', REPORTS)]]) }
    const def = { id: 'u_loose', compute: { kind: 'ast', ast: ast.ast }, plots: [{ key: 'value', style: 'line' }],
      meta: { formulaDataReads: ['EV-FRD-D0'] } }
    const col = interpret(ast.ast, bars, undefined, undefined, undefined,
      { tf: 'D', symbols: resolveFormulaSymbols(def, ctx).symbols })
    expect(col[0] === 1 || col[0] === true).toBe(true)
  })
})
