// app/src/components/chart/engine/serverFilingsParity.test.js
//
// ─── ⭐⭐ THE SERVER LANES READ COMPANY FILINGS: THE CHART'S COLUMN IS THE SERVER'S, BAR FOR BAR (2026-11-30) ──────────
//
// `serverFilingsParity.json` beside this file is WRITTEN by the server (`tests/test_ast_data_supply_filings.py`, which
// recomputes it on every run, so it cannot go stale): the financial door's own points for three real issuers (AAPL,
// MSFT, NVDA: EDGAR company facts through the store's derivation, #3491) and, for each formula, the column the server's
// alert lane computes (`ast_data_supply` places each read, `ast_interpret` evaluates the tree), run-length encoded.
// Here the SAME formula goes through the member's path on the chart (`applyPatch` builds the definition, `computeFor`
// computes it with the SAME document as the chart's financial supply), and the chart's column must BE the server's:
// the same bars withheld, the same number on every other bar. The formulas are the L20 table's eight numbers (EPS and
// sales growth for the last four quarters, each against the same quarter a year earlier), the latest quarter's EPS,
// and the fiscal year with the one before it.
import { describe, it, expect } from 'vitest'
import PARITY from './serverFilingsParity.json'
import { FINANCIAL_KEY } from './pineFinancial'
import { computeFor } from './nativeRegistry'
import { applyPatch } from '../builder/authoring/applyPatch'

const unrle = (runs) => runs.flatMap(([v, n]) => new Array(n).fill(v))

function weekdays(first, last) {
  const out = []
  const end = Date.parse(`${last}T00:00:00Z`)
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= end; t += 86400000) {
    const d = new Date(t)
    const dow = d.getUTCDay()
    if (dow >= 1 && dow <= 5) out.push(d.toISOString().slice(0, 10))
  }
  return out
}

// the server's bars, key for key: every weekday, one session a day (`test_ast_data_supply_filings.bars`)
const CHART = weekdays(PARITY.first, PARITY.last).map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 1000 + i }))

function ctxFor(symbol) {
  return { tf: 'D', symbol: { ticker: symbol, exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: PARITY.documents[symbol], symbol, rev: '1' }]]),
    exchangeOf: () => null }
}

function chartColumn(c) {
  const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: `parity ${c.key}`, placement: 'pane', outputs: [{ key: c.key, label: c.key, tree: c.tree }] }] }
  const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: c.symbol } })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  const cols = computeFor(r.definition, CHART, undefined, ctxFor(c.symbol))
  const col = cols[c.key] || cols[Object.keys(cols)[0]]
  return Array.from(col, (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))
}

describe('the server fixture is not vacuous', () => {
  it('three issuers, eleven formulas each, every column as long as the chart, with values and withheld bars', () => {
    expect(Object.keys(PARITY.documents).sort()).toEqual(['AAPL', 'MSFT', 'NVDA'])
    expect(PARITY.cases.length).toBe(33)
    for (const c of PARITY.cases) {
      const col = unrle(c.expect)
      expect(col.length, c.id).toBe(CHART.length)
      expect(col.some((v) => v !== null), c.id).toBe(true)
    }
    expect(unrle(PARITY.cases.find((c) => c.id === 'NVDA epsGrowth3').expect)[0]).toBe(null)
  })
})

describe('⭐⭐ the chart computes the server\'s column, bar for bar, through the member path', () => {
  for (const c of PARITY.cases) {
    it(c.id, () => {
      const want = unrle(c.expect)
      const got = chartColumn(c)
      expect(got.length).toBe(want.length)
      const bad = []
      for (let i = 0; i < want.length && bad.length < 3; i += 1) {
        if (got[i] !== want[i]) bad.push([CHART[i].t, got[i], want[i]])
      }
      expect(bad).toEqual([])
    })
  }
})

describe('CONTROL: the comparison can fail', () => {
  it('a column read one quarter later than the server read it disagrees on the bars where a filing stepped', () => {
    const c = PARITY.cases.find((x) => x.id === 'NVDA epsGrowth0')
    const shifted = { ...c, tree: JSON.parse(JSON.stringify(c.tree).replaceAll('EV-FED-QB4', 'EV-FED-QB5')
      .replaceAll('"EV-FED-Q0"', '"EV-FED-QB1"')) }
    const got = chartColumn(shifted)
    const want = unrle(c.expect)
    expect(got.some((v, i) => v !== want[i])).toBe(true)
  })
})
