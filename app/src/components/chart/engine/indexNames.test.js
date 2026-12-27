// app/src/components/chart/engine/indexNames.test.js
//
// ─── INDEXES READ UNDER TRADINGVIEW'S OTHER NAMES ───
//
// Which spellings carry the same bars was captured, not assumed (`vw-index-names` on AMEX:SPY 1D, `vw-index-names-own-tf` on 1W,
// 60 and 5, 2026-12-12; the counts are in `requestWitnesses.json`). `TVC:DJI` is another series, and refused; `INDEX:ADVN` another count, read from UCT's own.
import { describe, it, expect } from 'vitest'
import { translatePine } from './ast/pine'
import { breadthSourceNote } from './pineBreadth'
import { resolveOtherSymbols, fetchableOtherSymbols, witnessRowOf, requestWitnessRows, spellingUnservable, OTHER_SYMBOL_REFUSAL as R } from './otherSymbols'

const docOf = (...lines) => {
  const t = translatePine(['//@version=5', 'indicator("w")', ...lines].join('\n'), { strict: true })
  const trees = Object.fromEntries((t.outputs || []).flatMap((o, i) => (o && o.ast ? [[`p${i}`, o.ast]] : [])))
  return { id: 'u_w', compute: { kind: 'ast', trees }, meta: { recurrenceOrigin: 'pine', ...(t.otherSymbols ? { otherSymbols: t.otherSymbols } : {}) } }
}
const utc = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000
const bars = (rows) => rows.map(([d, c]) => ({ t: utc(d), o: c, h: c, l: c, c, v: 0 }))
const resolve = (def, store, rows, tf = 'D', key = store) => resolveOtherSymbols(def, { tf, symbol: { ticker: 'SPY', exchange: 'AMEX' },
  exchangeOf: () => null, secondary: new Map([[key, { bars: bars(rows), status: 'available' }]]) })
const read = (s) => `plot(request.security("${s}", timeframe.period, close))`
const WEEK = [['2026-09-01', 10], ['2026-09-02', 11], ['2026-09-03', 12], ['2026-09-04', 13], ['2026-09-08', 14], ['2026-09-09', 15]]   // Labor Day: 09-07

describe('index names', () => {
  it.each([
    ['SP:SPX', ['SPCFD:SPX', 'TVC:SPX', 'CBOE:SPX'], 'SPX'], ['TVC:RUT', ['RUSSELL:RUT', 'CBOE:RUT'], 'RUT'],
    ['NASDAQ:NDX', ['TVC:NDX'], 'NDX'], ['DJ:DJI', ['DJCFD:DJI'], 'DJX'], ['CBOE:VIX', ['TVC:VIX'], 'VIX'],
  ])('%s and its other names are one row, and fetch one key', (main, others, store) => {
    const row = witnessRowOf(...main.split(':'))
    expect(row.store).toBe(store)
    for (const s of [main, ...others]) {
      expect(witnessRowOf(...s.split(':')), s).toBe(row)
      expect(spellingUnservable(s), s).toBeNull()
      expect(fetchableOtherSymbols(docOf(read(s))), s).toEqual([store])
    }
  })
  // TradingView opens the index for the bare letters too (hist-check-904, RDDT 1D, 694 bars, 2026-12-27)
  it.each([['SPX', 'SP:SPX'], ['NDX', 'NASDAQ:NDX'], ['RUT', 'TVC:RUT'], ['VIX', 'CBOE:VIX']])('a bare %s is %s, the same row and the same bars', (bare, full) => {
    expect(witnessRowOf('', bare)).toBe(witnessRowOf(...full.split(':')))
    expect(spellingUnservable(bare)).toBeNull()
    expect(fetchableOtherSymbols(docOf(read(bare)))).toEqual([bare])
    expect(fetchableOtherSymbols(docOf(read(bare), read(full)))).toEqual([bare])
    const [a, b] = [bare, full].map((s) => resolve(docOf(read(s)), bare, WEEK))
    expect(a.served).toEqual([bare])
    expect(a.symbols[bare].map((x) => [x.t, x.c])).toEqual(b.symbols[bare].map((x) => [x.t, x.c]))
  })
  it('⛔ a bare DJI is another series (hist-check-904: apart on 693 of 694 bars), and is refused by name', () => {
    expect(witnessRowOf('', 'DJI')).toBeNull()
    expect(spellingUnservable('DJI').code).toBe(R.BARE)
    expect(fetchableOtherSymbols(docOf(read('DJI')))).toEqual([])
  })
  it('one script reading two names of one index reads one series', () => {
    const def = docOf(read('SP:SPX'), read('SPCFD:SPX'))
    expect(fetchableOtherSymbols(def)).toEqual(['SPX'])
    const r = resolve(def, 'SPX', WEEK)
    expect([r.served, r.refused]).toEqual([['SPX'], []])
  })
  it('each session reads the one before it', () => {
    const r = resolve(docOf(read('TVC:RUT')), 'RUT', WEEK)
    expect(r.symbols.RUT.map((b) => [b.t, b.c])).toEqual([['2026-09-02', 10], ['2026-09-03', 11], ['2026-09-04', 12], ['2026-09-08', 13], ['2026-09-09', 14]])
  })
  it('the Dow is held over 100 and read at its own quote, to the cent; the held bars themselves are untouched', () => {
    const quotes = [['2026-09-01', 50738.8], ['2026-09-02', 50735.17], ['2026-09-03', 49148.59]]
    const held = bars(quotes.map(([d, q]) => [d, q / 100]))
    const before = JSON.stringify(held)
    const ask = () => resolveOtherSymbols(docOf(read('DJ:DJI')), { tf: 'D', symbol: { ticker: 'SPY', exchange: 'AMEX' }, exchangeOf: () => null,
      secondary: new Map([['DJX', { bars: held, status: 'available' }]]) })
    expect(ask().symbols.DJI.map((b) => [b.t, b.c])).toEqual([['2026-09-02', 50738.8], ['2026-09-03', 50735.17]])
    expect(JSON.stringify(held)).toBe(before)
    expect(Object.entries(requestWitnessRows()).filter(([, r]) => r.scale).map(([k]) => k)).toEqual(['DJ:DJI'])
  })
  it('every Dow quote in cents comes back exactly', () => {
    const bad = []
    for (let q = 4000000; q < 5500000; q += 7) if (Math.round((q / 100 / 100) * 100 * 100) / 100 !== q / 100) bad.push(q)
    expect(bad).toEqual([])
  })
  it('⛔ VIX: the session after a market holiday has no row (TradingView reads the holiday\'s own bar, which our store lacks)', () => {
    const r = resolve(docOf(read('TVC:VIX')), 'VIX', WEEK)
    expect(r.symbols.VIX.map((b) => b.t)).toEqual(['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-09'])
  })
  it('CONTROL: before 2022 VIX held no holiday bar, and that session is read', () => {
    const r = resolve(docOf(read('TVC:VIX')), 'VIX', [['2019-08-30', 1], ['2019-09-03', 2], ['2019-09-04', 3]])
    expect(r.symbols.VIX.map((b) => [b.t, b.c])).toEqual([['2019-09-03', 1], ['2019-09-04', 2]])
  })
  it.each([['CBOE:VIX', 'VIX', '5'], ['CBOE:VIX', 'VIX', 'W'], ['NASDAQ:NDX', 'NDX', '5'], ['NASDAQ:NDX', 'NDX', '60'], ['TVC:RUT', 'RUT', '15']])(
    '⛔ %s on a chart no capture matched (%s, %s) refuses by its timeframe', (s, store, tf) => {
      const r = resolve(docOf(read(s)), store, WEEK, tf)
      expect(r.served).toEqual([])
      expect(r.refused[0].code).toBe(R.WITNESS_TIMEFRAME)
    })
  it.each([['TVC:DJI', /official close/]])('⛔ %s says why it is not the series we hold', (s, why) => {
    expect(spellingUnservable(s).reason).toMatch(why)
  })
  it.each(['TVC:DJI'])('⛔ %s refuses by name', (s) => {
    expect(witnessRowOf(...s.split(':'))).toBeNull()
    expect(spellingUnservable(s).code).toBe(R.VENUE_FOREIGN)
  })
  // (owner, 2026-12-26: a script that reads one of these draws from UCT's own count, and is told so; it was refused by name before)
  it.each([['INDEX:ADVN', 'ADVN.NY'], ['INDEX:DECN', 'DECL.NY']])('%s is still another count: it reads UCT\'s own, and says whose', (s, ours) => {
    expect(spellingUnservable(s)).toBeFalsy()
    const row = witnessRowOf(...s.split(':'))
    expect(row.kind).toBe('breadth')
    expect(row.store).toBe(`USI~${ours}`)
    expect(breadthSourceNote(...s.split(':').reverse())).toMatch(/UCT/)
  })
})
