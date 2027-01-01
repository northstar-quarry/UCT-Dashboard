// app/src/components/chart/engine/serverDocumentReadsParity.test.js
//
// ⭐⭐ (2026-12-27) THE CHART'S ANSWER FOR EVERY FIGURE OF A SYMBOL'S DOCUMENT THE ALERT LANE READS SINCE THAT DAY, WRITTEN
// BY THE CHART ITSELF. Until then alerts read five stores of the financial door by a hand-kept list
// (`serverFamiliesParity.test.js` holds those); the chart read every one the catalogue names (RS Rating, the gamma levels
// and their daily record, dark pool, analysts, insiders, 13F, each earnings report and the reports before it, open
// interest, Treasury yields ...), so a formula reading one drew on the chart and was refused in an alert.
//
// ONE CASE PER VOCABULARY READ, none hand-listed: every `financial` read of the vocabulary whose catalogue store is not
// one of those five. Each is fed the document the chart is fed (`/api/pine/financial/<symbol>`, that field only, so a read
// wired to another field's key answers nothing) and computed through the member path (`computeFor`). The columns are
// written to `tests/fixtures/ast/document_reads_parity.json` (`WRITE_DOCUMENT_READS_PARITY=1`, one case per line), and
// the server's twin (`api/services/ast_data_supply.py`) must give the same columns, exactly
// (`tests/test_ast_data_supply_document_reads.py`). Without the env flag this file asserts the committed columns ARE
// the chart's.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { FINANCIAL_KEY, LATEST_ONLY_SERIES } from './pineFinancial'
import { FORMULA_DATA_READS } from './ast/parse'
import CATALOG from './pineDataCatalog.json'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/ast/document_reads_parity.json')

// the stores `serverFamiliesParity.test.js` holds (and company filings, `serverFilingsParity.test.js`)
const HELD_ELSEWHERE = new Set(['iv_history', 'options_straddle', 'market_tide', 'short_data'])

// Every session 2026-11-02 .. 2026-12-04 (Thanksgiving, 11-26, is not one): 24 bars, each with its own open and close
// (the move across a report is read from them).
const DAYS = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10',
  '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20',
  '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03',
  '2026-12-04']
const CHART = DAYS.map((t, i) => ({ t, o: 100 + i * 1.5, h: 103 + i * 1.5, l: 98 + i * 1.5, c: 101 + i * 1.25 + (i % 3), v: 1000 + i }))

const FIELDS = CATALOG.families.financial.fields
const dayNum = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000)
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
// a number that is this field's own (a read answered from another field's points is another column)
const baseOf = (id) => [...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9973, 7) / 10

/** The document field the chart is sent for `id`, shaped as its store shapes it (`pine_financial_uct.py`). */
function fieldOf(id) {
  const spec = FIELDS[id]
  const series = spec.periods.D
  const base = baseOf(id)
  let points
  if (spec.current) {
    // `current_point`: ONE point, in force for the session it was computed in and no other (so it is read on the
    // chart's newest bar, and an older one on no bar at all: every bar after it is unknown)
    points = [{ publicAt: 1_790_000_000, knownFrom: DAYS[23], v: base, periodEnd: DAYS[23], method: 'current', staleFrom: '2026-12-07' }]
  } else if (spec.store === 'listing') {
    // `listing_points`: one point, in force from the first session the symbol traded, its value that day's number
    points = [{ publicAt: 1_790_000_000, knownFrom: DAYS[3], v: dayNum(DAYS[3]), periodEnd: DAYS[3], method: 'direct', staleFrom: null }]
  } else if (spec.store === 'earnings_reports') {
    // `report_points`: one point per report, known from the session after its report date, never stale; a derived
    // series carries its report date's day number. Ten reports, so the deepest lag (seven back) still reads past the
    // one report whose estimate UCT does not hold
    const reports = series === LATEST_ONLY_SERIES ? [9] : [1, 3, 5, 7, 9, 11, 13, 15, 17, 19]
    points = reports.map((at, j) => {
      const v = spec.derive ? dayNum(DAYS[at]) : (id.includes('ESTIMATE') && j === 1 ? null : base + j * 0.07)
      return { publicAt: 1_790_000_000 + j, knownFrom: DAYS[at + 1], v, periodEnd: DAYS[at], method: v === null ? 'gap' : 'direct', staleFrom: null }
    })
  } else {
    // a daily record (`_point`): a reading, a gap, a reading gone stale before the next, then one still in force
    const plan = [[2, base, 5], [3, null], [4, base + 1.5, 5], [8, base - 2.25, 3], [15, base + 4, 60]]
    points = plan.map(([at, v, stale], j) => ({ publicAt: 1_790_000_000 + j, knownFrom: DAYS[at], v, periodEnd: DAYS[at],
      method: v === null ? 'gap' : 'direct', staleFrom: v === null ? null : plusDays(DAYS[at], stale) }))
  }
  return { id, period: 'D', state: 'ok', knownFrom: points.find((p) => p.v !== null).knownFrom, points }
}

const CASES = Object.values(FORMULA_DATA_READS)
  .filter((r) => r.family === 'financial' && FIELDS[r.field] && FIELDS[r.field].store && !HELD_ELSEWHERE.has(FIELDS[r.field].store))
  .sort((a, b) => (a.ticker < b.ticker ? -1 : 1))
  .map((r) => ({ id: `${r.ticker} (${r.field})`, ticker: r.ticker, field: r.field, store: FIELDS[r.field].store,
    financial: { schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready',
      refreshedAt: 1, fields: { [`${r.field}:D`]: fieldOf(r.field) } } }))

function chartColumn(c) {
  const tree = { type: 'sym', value: c.ticker, args: [{ type: 'series', name: 'close' }] }
  const def = { id: 'u_docreads', name: 'dr', version: 1, compute: { kind: 'ast', ast: tree }, plots: [{ key: 'a', style: 'line' }],
    meta: { formulaDataReads: [c.ticker] } }
  const secondary = new Map([[FINANCIAL_KEY, { status: 'available', financial: c.financial, symbol: 'AAPL', rev: '1' }]])
  const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    exchangeOf: () => null, secondary, today: '2026-12-04' }
  const cols = computeFor(def, CHART, undefined, ctx)
  return { values: Array.from(cols.a || []).map((v) => (Number.isNaN(v) ? null : v)), errors: Object.values(columnErrors(cols)) }
}

const HEAD = 'GENERATED by app/src/components/chart/engine/serverDocumentReadsParity.test.js '
  + '(WRITE_DOCUMENT_READS_PARITY=1): the chart\'s own column for every figure of a symbol\'s document the alert lane reads '
  + 'since 2026-12-27, on daily bars, from the document the chart is fed. tests/test_ast_data_supply_document_reads.py '
  + 'holds the server lane to these columns, exactly. Never hand-edited.'

/** One case per line: 72 documents pretty-printed are a seven-thousand-line diff nobody reads. */
const written = () => ['{', ` "_": ${JSON.stringify(HEAD)},`, ' "tf": "D", "symbol": "AAPL",', ` "chart": ${JSON.stringify(CHART)},`, ' "cases": [',
  CASES.map((c) => `  ${JSON.stringify({ ...c, expect: chartColumn(c).values })}`).join(',\n'), ' ]', '}', ''].join('\n')

describe('the chart\'s columns for the document figures the alert lane reads (the parity fixture)', () => {
  it('is every such read of the vocabulary, each of them a store the older fixture does not hold', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(78)
    expect(new Set(CASES.map((c) => c.ticker)).size).toBe(CASES.length)
    // a report back (`DB<k>`), a move across a report, the days since one, a latest-only read and a current level are all here
    expect(CASES.some((c) => /-DB7$/.test(c.ticker))).toBe(true)
    for (const kind of ['gap', 'daysSince']) expect(CASES.some((c) => FIELDS[c.field].derive === kind), kind).toBe(true)
    expect(CASES.some((c) => FIELDS[c.field].periods.D === LATEST_ONLY_SERIES)).toBe(true)
    expect(CASES.some((c) => FIELDS[c.field].current)).toBe(true)
  })
  it('every case computes on the chart with no column error, and draws a value somewhere and none somewhere', () => {
    for (const c of CASES) {
      const { values, errors } = chartColumn(c)
      expect(values.length, c.id).toBe(CHART.length)
      expect(errors, c.id).toEqual([])
      expect(values.some((v) => v !== null), c.id).toBe(true)
      expect(values.some((v) => v === null), c.id).toBe(true)
    }
  })
  it('the committed fixture IS the chart\'s answer (regenerate with WRITE_DOCUMENT_READS_PARITY=1)', () => {
    if (process.env.WRITE_DOCUMENT_READS_PARITY === '1') {
      fs.writeFileSync(FILE, written())
      return
    }
    expect(JSON.parse(fs.readFileSync(FILE, 'utf-8'))).toEqual(JSON.parse(written()))
  })
})
