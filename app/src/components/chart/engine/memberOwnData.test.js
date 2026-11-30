// G14 (2026-11-30) — the member's own journal, positions and alerts as the chart reads them. A chart-scoped series
// (`MY:OWN_ENTRIES`) is fetched for THIS chart's symbol (`/api/bars/MY:OWN_ENTRIES@AAPL`) and filed under the
// formula's own ticker, so the binder reads it like any member series; with no chart symbol it is never asked for.
// Mutation-proved by ci/mutants/g14-i4.json.
import { describe, it, expect } from 'vitest'
import { parseFormula } from './ast/parse.js'
import { resolveFormulaSymbols } from './otherSymbols'
import { chartBarsWindows, secondaryNeedUrls } from './useSecondarySources'
import { OWN_DATA_CHART_SCOPED, isChartScopedOwnData, ownDataFetchSymbol, isMemberSeriesTicker } from './memberSeries'

const formulaDef = (src) => {
  const tree = parseFormula(src).ast
  return { id: 'g14-fixture', compute: { kind: 'ast', fn: 'h', ast: tree, trees: { v: tree } },
    plots: [{ key: 'v', label: 'Value' }], inputs: [], meta: { name: 'Fixture' } }
}

describe('own data on the chart symbol', () => {
  it('the grammar admits every own-data ticker as a member series', () => {
    for (const t of [...OWN_DATA_CHART_SCOPED, 'MY:OWN_AVG_R', 'MY:OWN_AVG_R_VCP']) {
      expect(isMemberSeriesTicker(t)).toBe(true)
      expect(parseFormula(`sym('${t}', close) > 0`).ast).toBeTruthy()
    }
  })

  it('a chart-scoped series is fetched for the chart symbol; a whole-journal one as itself', () => {
    expect(ownDataFetchSymbol('MY:OWN_ENTRIES', 'aapl')).toBe('MY:OWN_ENTRIES@AAPL')
    expect(ownDataFetchSymbol('MY:OWN_SHARES', 'BRK-B')).toBe('MY:OWN_SHARES@BRK-B')
    expect(ownDataFetchSymbol('MY:OWN_AVG_R', 'AAPL')).toBe('MY:OWN_AVG_R')
    expect(ownDataFetchSymbol('MY:VIX_TERM', 'AAPL')).toBe('MY:VIX_TERM')
    expect(ownDataFetchSymbol('SPY', 'AAPL')).toBe('SPY')
    expect(ownDataFetchSymbol('MY:OWN_EXITS', null)).toBe(null)
    expect(ownDataFetchSymbol('MY:OWN_EXITS', 'not a symbol')).toBe(null)
    expect(isChartScopedOwnData('MY:OWN_AVG_R')).toBe(false)
  })

  it('the chart asks for the scoped symbol and files the answer under the formula ticker', () => {
    const w = chartBarsWindows(['MY:OWN_ENTRIES', 'MY:OWN_AVG_R', 'SPY'], 'D', 300, 'NVDA')
    const by = Object.fromEntries(w.map((x) => [x.key, x.symbol]))
    expect(by).toEqual({ 'MY:OWN_ENTRIES': 'MY:OWN_ENTRIES@NVDA', 'MY:OWN_AVG_R': 'MY:OWN_AVG_R', SPY: 'SPY' })
    const urls = secondaryNeedUrls(['MY:OWN_ENTRIES'], 'D', 300, 'NVDA')
    expect(urls).toEqual([`/api/bars/${encodeURIComponent('MY:OWN_ENTRIES@NVDA')}?tf=D&bars=300`])
  })

  it('with no chart symbol a chart-scoped series is never asked for', () => {
    const w = chartBarsWindows(['MY:OWN_ENTRIES', 'SPY'], 'D', 300, null)
    expect(w.map((x) => x.key)).toEqual(['SPY'])
  })

  it('the binder reads the filed series under the formula ticker, and names it when it is not in hand', () => {
    const def = formulaDef("sym('MY:OWN_ENTRIES', close) > 0")
    const bars = [{ t: '2026-11-27', o: 1, h: 1, l: 1, c: 1, v: 0 }]
    const served = resolveFormulaSymbols(def, { secondary: new Map([['MY:OWN_ENTRIES', { bars, status: 'available' }]]) })
    expect(served.served).toEqual(['MY:OWN_ENTRIES'])
    const missing = resolveFormulaSymbols(def, { secondary: new Map() })
    expect(missing.refused.map((r) => r.ticker)).toEqual(['MY:OWN_ENTRIES'])
  })
})
