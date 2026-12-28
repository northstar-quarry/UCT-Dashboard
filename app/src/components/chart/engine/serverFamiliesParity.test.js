// app/src/components/chart/engine/serverFamiliesParity.test.js
//
// ⭐⭐ E106 Unit 8 + C9 (2026-11-29) — THE CHART'S ANSWER FOR EVERY UCT DATA FAMILY THE SERVER NOW READS, WRITTEN BY THE
// CHART ITSELF. Each case is one family's read on daily chart bars, fed exactly what the chart is fed (a `bars` venue
// read: the `/api/bars/<ticker>` answer with its `freshness` block; a financial-door read: the
// `/api/pine/financial/<symbol>` document), computed through the member path (`computeFor`). The columns are written to
// `tests/fixtures/ast/unit8_server_families_parity.json` (`WRITE_UNIT8_PARITY=1`), and the server's twin
// (`api/services/ast_data_supply.py` + `ast_interpret.interpret`) must give the same columns, exactly
// (`tests/test_ast_data_supply.py`). Without the env flag this file asserts the committed columns ARE the chart's.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { storeTickerOf } from './otherSymbols'
import { FINANCIAL_KEY } from './pineFinancial'
import { EVENTS_KEY } from './pineEvents'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/ast/unit8_server_families_parity.json')

// Every session 2026-11-02 .. 2026-12-04 (Thanksgiving, 11-26, is not one): 24 bars.
const DAYS = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10',
  '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20',
  '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03',
  '2026-12-04']
const CHART = DAYS.map((t, i) => ({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))

const CLOSE = { type: 'series', name: 'close' }
const sym = (t) => ({ type: 'sym', value: t, args: [CLOSE] })
const num = (v) => ({ type: 'num', value: v })
const op = (name, a, b) => ({ type: 'op', name, args: [a, b] })
const call = (name, ...args) => ({ type: 'call', name, args })

// a `bars` venue answer: one row per listed day (a day left out is a hole), value f(i)
const rows = (f, skip = []) => DAYS.map((t, i) => ({ t, i })).filter(({ t }) => !skip.includes(t))
  .map(({ t, i }) => { const c = f(i); return { t, o: c, h: c, l: c, c, v: 0 } })
const daily = (last, lateFrom, nextDue) => ({ rule: 'daily', lastUpdated: last, historyBegins: '2007-01-03', nextDue, lateFrom })

// a financial-door point (`pine_financial.py`: {publicAt, knownFrom, v, periodEnd, method, staleFrom})
const pt = (d, v, staleFrom, k) => ({ publicAt: 1_790_000_000 + k, knownFrom: d, v, periodEnd: d,
  method: v === null ? 'gap' : 'direct', staleFrom: v === null ? null : staleFrom })
const field = (id, points) => ({ id, period: 'D', state: 'ok', knownFrom: points.find((p) => p.v !== null).knownFrom,
  points: points.map((p, k) => pt(p[0], p[1], p[2], k)) })
const finDoc = (fields) => ({ schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok',
  state: 'ready', refreshedAt: 1, fields })

// the events door's document (`pine_events.py`: {symbol, families: {<family>: {state, rows, knownFrom}}})
const evFam = (knownFrom, rows) => ({ state: 'ok', rows, knownFrom })
const evDoc = (families) => ({ schema: 'uct.pine-events/v1', symbol: 'AAPL', refreshedAt: 1, state: 'ready',
  families: { earnings: { state: 'empty', rows: [], knownFrom: null }, dividends: { state: 'empty', rows: [], knownFrom: null },
    splits: { state: 'empty', rows: [], knownFrom: null }, ...families } })

const CASES = [
  { id: 'uct_breadth: UCTA50, sma over a day the series does not hold', family: 'uct_breadth',
    tree: call('sma', sym('UCTA50'), num(3)),
    bars: { UCTA50: { bars: rows((i) => 40 + i * 1.5, ['2026-11-10']), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
  { id: 'uct_breadth: UCTHS, the feed stopped after 11-20 (a stale server carries it)', family: 'uct_breadth',
    tree: op('>', sym('UCTHS'), num(50)),
    bars: { UCTHS: { bars: rows((i) => (DAYS[i] <= '2026-11-20' ? 45 + i : 59)), freshness: daily('2026-11-20', '2026-11-24', '2026-11-23') } } },
  { id: 'mi_sentiment: AAII:BULLS, the survey of 11-18 and nothing after', family: 'mi_sentiment',
    tree: sym('AAII:BULLS'),
    bars: { 'AAII:BULLS': { bars: rows((i) => (DAYS[i] < '2026-11-11' ? 35 : DAYS[i] < '2026-11-18' ? 37.5 : 41.25)),
      freshness: { rule: 'weekly-survey', lastUpdated: '2026-11-18', historyBegins: '1987-07-24', nextDue: '2026-11-26', lateFrom: '2026-11-28' } } } },
  { id: 'mi_positioning: COT:ES:COMM, the 11-20 release and the next one late', family: 'mi_positioning',
    tree: call('sma', sym('COT:ES:COMM'), num(2)),
    bars: { 'COT:ES:COMM': { bars: rows((i) => (DAYS[i] < '2026-11-13' ? -120000 : DAYS[i] < '2026-11-20' ? -118500 : -117250)),
      freshness: { rule: 'weekly-cot', lastUpdated: '2026-11-20', historyBegins: '2006-06-13', nextDue: '2026-11-27', lateFrom: '2026-12-01' } } } },
  { id: 'mi_volatility: CBOE:VVIX, a day over day change', family: 'mi_volatility',
    tree: op('-', sym('CBOE:VVIX'), { type: 'offset', value: 1, args: [sym('CBOE:VVIX')] }),
    bars: { 'CBOE:VVIX': { bars: rows((i) => 90 + ((i * 7) % 11)), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
  { id: 'mi_breadth: US:ADR, its feed late from 12-02', family: 'mi_breadth',
    tree: sym('US:ADR'),
    bars: { 'US:ADR': { bars: rows((i) => 1 + (i % 5) / 4), freshness: daily('2026-11-27', '2026-12-01', '2026-11-30') } } },
  { id: 'mi_mcclellan: US:MCO, a hole and a running max', family: 'mi_mcclellan',
    tree: call('highest', sym('US:MCO'), num(4)),
    bars: { 'US:MCO': { bars: rows((i) => -30 + i * 3 - (i % 3) * 7, ['2026-11-17']), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
  { id: 'financial: EV-FIV-D0 (options log ATM IV), a gap and a stale reading', family: 'options_iv',
    tree: sym('EV-FIV-D0'),
    financial: finDoc({ 'UCT_ATM_IV:D': field('UCT_ATM_IV', [['2026-11-03', 31, '2026-11-08'], ['2026-11-04', null],
      ['2026-11-05', 29, '2026-11-10'], ['2026-11-06', 30.5, '2026-11-11'], ['2026-11-16', 33, '2026-11-21'],
      ['2026-11-17', 34, '2026-12-30']]) }) },
  { id: 'financial: EV-FMT-D0 / EV-FMC-D0 / EV-FMP-D0 (market tide), calls less puts', family: 'market_tide',
    tree: op('-', op('-', sym('EV-FMC-D0'), sym('EV-FMP-D0')), sym('EV-FMT-D0')),
    financial: finDoc({
      'UCT_MARKET_TIDE_NET:D': field('UCT_MARKET_TIDE_NET', [['2026-11-03', 1.5e8, '2026-11-08'], ['2026-11-04', -2e7, '2026-11-09'],
        ['2026-11-05', 3e7, '2026-11-10'], ['2026-11-06', 4e7, '2026-11-11'], ['2026-11-09', 5e7, '2026-12-30']]),
      'UCT_MARKET_TIDE_CALLS:D': field('UCT_MARKET_TIDE_CALLS', [['2026-11-03', 4e8, '2026-11-08'], ['2026-11-04', 2e8, '2026-11-09'],
        ['2026-11-05', 3e8, '2026-11-10'], ['2026-11-06', 3.5e8, '2026-11-11'], ['2026-11-09', 3.6e8, '2026-12-30']]),
      'UCT_MARKET_TIDE_PUTS:D': field('UCT_MARKET_TIDE_PUTS', [['2026-11-03', 2.5e8, '2026-11-08'], ['2026-11-04', 2.2e8, '2026-11-09'],
        ['2026-11-05', 2.7e8, '2026-11-10'], ['2026-11-06', null], ['2026-11-09', 3.1e8, '2026-12-30']]),
    }) },
  { id: 'financial: EV-FSP-D0 (front ATM straddle), stale after five days', family: 'options_straddle',
    tree: call('sma', sym('EV-FSP-D0'), num(2)),
    financial: finDoc({ 'UCT_ATM_STRADDLE_PCT:D': field('UCT_ATM_STRADDLE_PCT', [['2026-11-02', 4.2, '2026-11-07'],
      ['2026-11-03', 4.4, '2026-11-08'], ['2026-11-04', 4.1, '2026-11-09'], ['2026-11-05', 3.9, '2026-11-10'],
      ['2026-11-20', 5.1, '2026-12-30']]) }) },
  { id: 'financial: FINRA EV-FSI-D0 / EV-FDC-D0 / EV-FSR-D0', family: 'finra_short',
    tree: op('+', op('/', sym('EV-FSI-D0'), num(1000000)), op('*', sym('EV-FDC-D0'), sym('EV-FSR-D0'))),
    financial: finDoc({
      'UCT_SHORT_INTEREST:D': field('UCT_SHORT_INTEREST', [['2026-10-27', 1.1e8, '2026-11-26'], ['2026-11-10', 1.2e8, '2026-12-10'],
        ['2026-11-25', 1.15e8, '2026-12-25']]),
      'UCT_DAYS_TO_COVER:D': field('UCT_DAYS_TO_COVER', [['2026-10-27', 1.8, '2026-11-26'], ['2026-11-10', 2.1, '2026-12-10'],
        ['2026-11-25', 2.0, '2026-12-25']]),
      'UCT_SHORT_VOLUME_RATIO:D': field('UCT_SHORT_VOLUME_RATIO', DAYS.slice(0, 23).map((d, i) => [d, i === 6 ? null : 0.4 + (i % 4) / 20,
        i >= 20 ? '2026-12-30' : DAYS[i + 3]])),
    }) },
  // ⭐ (2026-12-12) a UCT series and a symbol's financial document in ONE formula: the chart draws it (#5074), so the server
  // reads it too (it was refused on both, `data-read:mixed-venues`), held here to the chart's column
  { id: 'a UCT series less a financial read (options IV): the two venues in one formula', family: 'mixed_venues',
    tree: op('-', sym('UCTA50'), sym('EV-FIV-D0')),
    bars: { UCTA50: { bars: rows((i) => 40 + i), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } },
    financial: finDoc({ 'UCT_ATM_IV:D': field('UCT_ATM_IV', [['2026-11-03', 31, '2026-11-08'], ['2026-11-04', null],
      ['2026-11-05', 29, '2026-11-10'], ['2026-11-16', 33, '2026-12-30']]) }) },
  // ⭐⭐ (2026-12-27) the market-wide series the server reads from the route's own producers since that day
  // (`ast_data_supply.ROUTE_SERIES_FAMILIES`): the Breadth Library, UCT's economic series, FRED
  { id: 'breadth_library: NYSE:ADV less NASDAQ:A50, a hole in one', family: 'breadth_library',
    tree: op('-', sym('NYSE:ADV'), sym('NASDAQ:A50')),
    bars: { 'NYSE:ADV': { bars: rows((i) => 1400 + ((i * 37) % 300)), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') },
      'NASDAQ:A50': { bars: rows((i) => 48 + (i % 7), ['2026-11-12']), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
  { id: 'econ: ECON:UST10Y2Y, a three-day average, the series late from 11-27', family: 'econ',
    tree: call('sma', sym('ECON:UST10Y2Y'), num(3)),
    bars: { 'ECON:UST10Y2Y': { bars: rows((i) => 0.4 + (i % 6) / 20), freshness: daily('2026-11-24', '2026-11-27', '2026-11-25') } } },
  { id: 'fred: FRED:DGS10 above FRED:DFF, each day as it was published', family: 'fred',
    tree: op('>', sym('FRED:DGS10'), sym('FRED:DFF')),
    bars: { 'FRED:DGS10': { bars: rows((i) => 4.1 + ((i * 3) % 7) / 10, ['2026-11-11']), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') },
      'FRED:DFF': { bars: rows((i) => (DAYS[i] < '2026-11-19' ? 4.33 : 4.58)), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
  { id: 'econ_fred: FRED:AMTMNO, a monthly figure carried day to day and a month over month change', family: 'econ_fred',
    tree: op('-', sym('FRED:AMTMNO'), { type: 'offset', value: 5, args: [sym('FRED:AMTMNO')] }),
    bars: { 'FRED:AMTMNO': { bars: rows((i) => (DAYS[i] < '2026-11-05' ? 588000 : DAYS[i] < '2026-12-03' ? 591250 : 590100)),
      freshness: { rule: 'monthly', lastUpdated: '2026-12-03', historyBegins: '1992-02-01', nextDue: '2027-01-06', lateFrom: '2027-01-09' } } } },
  // ⭐⭐ (2026-12-28) a cash index (`ast_data_supply.INDEX_FAMILY`): the index chart's own bars, which carry no freshness
  // block. A session the copy does not hold (a hole, and the two sessions after it ends) is unknown, never carried
  { id: 'index: the chart\'s close over INDEX:SPX, a hole and a copy that ends two sessions early', family: 'index',
    tree: op('/', CLOSE, call('sma', sym('INDEX:SPX'), num(2))),
    bars: { 'INDEX:SPX': { bars: rows((i) => 6800 + ((i * 13) % 90), ['2026-11-12', '2026-12-03', '2026-12-04']) } } },
  // ⭐⭐ (2026-12-28) the chart symbol's own earnings, dividends and splits (`ast_data_supply.event_series`, the port of
  // `pineEvents.js::placeEvents` for the vocabulary's pairing: the newest event carried, read on the session after its date)
  { id: 'earnings: EV-EA-00 less EV-EE-00 (the surprise), two reports inside the chart', family: 'earnings',
    tree: op('-', sym('EV-EA-00'), sym('EV-EE-00')),
    events: evDoc({ earnings: evFam('2026-11-05', [{ date: '2026-11-05', actual: 1.64, estimate: 1.5 }, { date: '2026-11-18', actual: 1.71, estimate: 1.8 }]) }) },
  { id: 'earnings: a record that begins before its first report (a coverage start: known, no value yet)', family: 'earnings',
    tree: sym('EV-EA-00'),
    events: evDoc({ earnings: evFam('2026-11-03', [{ date: '2026-11-17', actual: 2.25, estimate: 2.1 }]) }) },
  { id: 'dividends: EV-DG-00, single precision, an ex-date on a session', family: 'dividends',
    tree: sym('EV-DG-00'),
    events: evDoc({ dividends: evFam('2026-11-09', [{ exDate: '2026-11-09', gross: 0.26, currency: 'USD' }, { exDate: '2026-11-27', gross: 0.27, currency: 'USD' }]) }) },
  { id: 'splits: EV-SN-00 over EV-SD-00, one dated on a day that is no session (11-26)', family: 'splits',
    tree: op('/', sym('EV-SN-00'), sym('EV-SD-00')),
    events: evDoc({ splits: evFam('2026-11-10', [{ date: '2026-11-10', numerator: 3, denominator: 2 }, { date: '2026-11-26', numerator: 4, denominator: 1 }]) }) },
  { id: 'two families in one tree: UCT breadth less Cboe VVIX, one of them late', family: 'mixed',
    tree: op('-', sym('UCTA50'), sym('CBOE:VVIX')),
    bars: { UCTA50: { bars: rows((i) => 40 + i), freshness: daily('2026-11-24', '2026-11-27', '2026-11-25') },
      'CBOE:VVIX': { bars: rows((i) => 90 + (i % 3), ['2026-11-05']), freshness: daily('2026-12-04', '2026-12-08', '2026-12-07') } } },
]

const tickersOf = (tree) => {
  const out = new Set()
  const stack = [tree]
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n !== 'object') continue
    if (n.type === 'sym') out.add(String(n.value))
    if (Array.isArray(n.args)) stack.push(...n.args)
  }
  return [...out].sort()
}

function chartColumn(c) {
  const def = { id: 'u_unit8', name: 'u8', version: 1, compute: { kind: 'ast', ast: c.tree }, plots: [{ key: 'a', style: 'line' }],
    meta: { formulaDataReads: tickersOf(c.tree) } }
  const secondary = new Map()
  for (const [t, p] of Object.entries(c.bars || {})) secondary.set(storeTickerOf(t), { status: 'available', ...p })
  if (c.financial) secondary.set(FINANCIAL_KEY, { status: 'available', financial: c.financial, symbol: 'AAPL', rev: '1' })
  if (c.events) secondary.set(EVENTS_KEY, { status: 'available', events: c.events, symbol: 'AAPL', rev: '1' })
  const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    exchangeOf: () => null, secondary }
  const cols = computeFor(def, CHART, undefined, ctx)
  return { values: Array.from(cols.a || []).map((v) => (Number.isNaN(v) ? null : v)), errors: Object.values(columnErrors(cols)) }
}

const derived = () => ({
  _: 'GENERATED by app/src/components/chart/engine/serverFamiliesParity.test.js (WRITE_UNIT8_PARITY=1): the chart\'s own '
    + 'column for each UCT data family the server reads (E106 Unit 8), on daily bars, from the inputs the chart is fed. '
    + 'tests/test_ast_data_supply.py holds the server lane to these columns, exactly. Never hand-edited.',
  tf: 'D', symbol: 'AAPL', chart: CHART,
  cases: CASES.map((c) => ({ id: c.id, family: c.family, tree: c.tree, bars: c.bars || {}, financial: c.financial || null,
    ...(c.events ? { events: c.events } : {}), expect: chartColumn(c).values })),
})

describe('the chart\'s columns for the server families (the parity fixture)', () => {
  it('every case computes on the chart with no column error, and draws a value somewhere and withholds somewhere', () => {
    for (const c of CASES) {
      const { values, errors } = chartColumn(c)
      expect(values.length, c.id).toBe(CHART.length)
      expect(errors, c.id).toEqual([])
      expect(values.some((v) => v !== null), c.id).toBe(true)
      expect(values.some((v) => v === null), c.id).toBe(true)
    }
  })
  it('the committed fixture IS the chart\'s answer (regenerate with WRITE_UNIT8_PARITY=1)', () => {
    const doc = derived()
    if (process.env.WRITE_UNIT8_PARITY === '1') {
      fs.writeFileSync(FILE, JSON.stringify(doc, null, 1) + '\n')
      return
    }
    expect(JSON.parse(fs.readFileSync(FILE, 'utf-8'))).toEqual(JSON.parse(JSON.stringify(doc)))
  })
})
