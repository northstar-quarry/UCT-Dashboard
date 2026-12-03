// ⭐⭐ (2026-12-01, lane D1) A DATA READ KEYED ANOTHER WAY THAN THE CHART'S BARS (`otherSymbols.js::placeDataReadRows`).
// An index's daily row is keyed by the unix UTC midnight of its session date (`api/index_bars.py`), a stock's by the
// date string, and `sym` matches `t` exactly: before this, every INDEX:SPX / CBOE:VIX value on a stock chart was blank.
// A Bitcoin day is a UTC day, closing after the stock session of the same date: each session reads the day before it.
import { describe, expect, it } from 'vitest'
import { DATA_READ_PLACEMENTS as P, placeDataReadRows, resolveFormulaSymbols } from './otherSymbols'
import { FORMULA_DATA_READS } from './ast/parse'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'

const utc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000
const row = (t, c) => ({ t, o: c, h: c, l: c, c, v: 0 })
const STOCK = ['2026-11-20', '2026-11-23', '2026-11-24'].map((d, i) => row(d, 100 + i))

describe('an index read is placed by its session date', () => {
  const spx = [row(utc('2026-11-20'), 6600), row(utc('2026-11-23'), 6650), row(utc('2026-11-24'), 6700)]

  it('on a stock chart: each UTC-midnight row is its session date, the same session', () => {
    const got = placeDataReadRows(spx, P.SESSION_DATE, { chartBars: STOCK })
    expect(got.map((b) => [b.t, b.c])).toEqual([['2026-11-20', 6600], ['2026-11-23', 6650], ['2026-11-24', 6700]])
  })

  it('on the index\'s own chart (numeric keys) its rows keep their keys', () => {
    expect(placeDataReadRows(spx, P.SESSION_DATE, { chartBars: spx })).toBe(spx)
  })

  it('the vocabulary names the placement for the index reads and VIX spot', () => {
    for (const t of ['INDEX:SPX', 'INDEX:NDX', 'INDEX:RUT', 'INDEX:DJX', 'CBOE:VIX']) {
      expect(FORMULA_DATA_READS[t].placement).toBe(P.SESSION_DATE)
    }
  })

  it('end to end through the bind: INDEX:SPX is read on every stock bar (blank before this)', () => {
    const def = { compute: { ast: { type: 'sym', value: 'INDEX:SPX', args: [{ type: 'series', name: 'close' }] } } }
    const secondary = new Map([['INDEX:SPX', { bars: spx, status: 'available' }]])
    const r = resolveFormulaSymbols(def, { secondary, chartBars: STOCK, tf: 'D' })
    expect(r.refused).toEqual([])
    expect(r.symbols['INDEX:SPX'].map((b) => b.t)).toEqual(['2026-11-20', '2026-11-23', '2026-11-24'])
  })
})

describe('inside a daily read below a day (E1: every bars read), the same placement on the daily bars', () => {
  const spx = [row(utc('2026-11-20'), 6600), row(utc('2026-11-23'), 6650), row(utc('2026-11-24'), 6700)]
  const entry = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })
  const DEF = { id: 'u_spx_d', compute: { kind: 'ast', ast: { type: 'tf', value: 'D', args: [
    { type: 'sym', value: 'INDEX:SPX', args: [{ type: 'series', name: 'close' }] }] } }, plots: [{ key: 'value', style: 'line' }] }

  it('INDEX:SPX read at D on a 5-minute chart is handed on the stock\'s own daily keys', () => {
    const frames = new Map([[frameKey('D', 'NVDA'), entry(STOCK)], [frameKey('D', 'INDEX:SPX'), entry(spx)]])
    const got = dailyReadSupplyFor(DEF, frames, 'NVDA', '5')
    expect(got.frame.symbols['INDEX:SPX'].map((b) => b.t)).toEqual(['2026-11-20', '2026-11-23', '2026-11-24'])
  })
})

describe('a Bitcoin read is placed on the session after its UTC day closes', () => {
  const btc = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24'].map((d, i) => row(d, 90000 + i))
  const read = FORMULA_DATA_READS['CRYPTO:BTCUSD']

  it('each session reads the newest day BEFORE it (Monday reads Sunday), never its own date', () => {
    const got = placeDataReadRows(btc, P.NEXT_SESSION, { chartBars: STOCK, symbol: 'NVDA' }, read)
    expect(got.map((b) => [b.t, b.c])).toEqual([['2026-11-23', 90002], ['2026-11-24', 90003]])
  })

  it('only the day just before the session: a hole stays a hole, never an older day carried forward', () => {
    const holed = btc.filter((b) => b.t !== '2026-11-22')            // Sunday missing
    const got = placeDataReadRows(holed, P.NEXT_SESSION, { chartBars: STOCK, symbol: 'NVDA' }, read)
    expect(got.map((b) => b.t)).toEqual(['2026-11-24'])               // Monday is not handed Saturday's close
  })

  it('on the pair\'s own chart its own days; with no sessions in hand it is not placed (null)', () => {
    expect(placeDataReadRows(btc, P.NEXT_SESSION, { chartBars: btc, symbol: 'BTCUSD' }, read)).toBe(btc)
    expect(placeDataReadRows(btc, P.NEXT_SESSION, {}, read)).toBe(null)
    expect(read.placement).toBe(P.NEXT_SESSION)
  })
})
