// ⭐⭐ (2026-12-22, found with set x X051) A MONTHLY READ ON A WEEKLY CHART IS THE CALENDAR MONTH: bar.tf('M', src, k) and
// bar.symbol(t, src, 'M') are computed on the days inside each week, exactly as on a daily chart. ⚰️ They grouped the chart's own
// weeks, so a "month" ran from Friday to Friday. The server's twin is tests/test_js_months_on_weekly.py, on the same days.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, MONTHS_FROM_WEEKS, MONTHS_FROM_DAY } from './scriptColumns'
import { scriptIntrabarNeeds, scriptIntrabarSupplyFor } from './dailyReadSupply.js'
import { framesNeeded } from './useCalcFrames.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const mondayOf = (t) => { let d = Date.parse(t); while (new Date(d).getUTCDay() !== 1) d -= 86400000; return iso(d) }
// Mon 2026-03-30 to Wed 2026-12-09, without its closed days: months end on every weekday but one
const DAYS = []
for (let d = Date.UTC(2026, 2, 30); d <= Date.UTC(2026, 11, 9); d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6 && !['2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26'].includes(iso(d))) DAYS.push(iso(d))
}
const daily = (base) => DAYS.map((t, j) => ({ t, o: base + j, h: base + 3 + (j * 7) % 31, l: base - 2 - (j * 5) % 23, c: base + 1 + j * 1.25, v: 5000 + j }))
const DAILY = daily(100), SPY = daily(400)
const weekly = (days, stamp) => [...new Set(days.map((b) => mondayOf(b.t)))].map((m) => {
  const w = days.filter((b) => mondayOf(b.t) === m)
  return { t: stamp === 'first' ? w[0].t : w[w.length - 1].t, o: w[0].o, h: Math.max(...w.map((b) => b.h)), l: Math.min(...w.map((b) => b.l)),
    c: w[w.length - 1].c, v: w.reduce((s, b) => s + b.v, 0) }
})
// BY HAND, none of the engine: the k-th last month finished before the month of `day`
const FOLD = { open: (m) => m[0].o, high: (m) => Math.max(...m.map((b) => b.h)), low: (m) => Math.min(...m.map((b) => b.l)),
  close: (m) => m[m.length - 1].c, volume: (m) => m.reduce((s, b) => s + b.v, 0), time: (m) => Date.parse(`${m[0].t.slice(0, 7)}-01`) }
const byHand = (rows, day, src, k = 0) => {
  const before = [...new Set(rows.map((b) => b.t.slice(0, 7)))].filter((m) => m < day.slice(0, 7))
  const m = before[before.length - 1 - k]
  return m ? FOLD[src](rows.filter((b) => b.t.slice(0, 7) === m)) : null
}
const lastDay = (t) => DAYS.filter((d) => mondayOf(d) === mondayOf(t)).pop()

const FIELDS = ['open', 'high', 'low', 'close', 'volume', 'time']
const SRC = `indicator({ timeframes: ['M'], outputs: { ${FIELDS.map((f) => `${f}: {}`).join(', ')}, two: {}, ma: {} }, compute(bar) {
  return { ${FIELDS.map((f) => `${f}: bar.tf('M', '${f}')`).join(', ')}, two: bar.tf('M', 'close', 2), ma: bar.tfTa('M', 'sma', 'close', 3) } } })`
const def = (source, keys, more = {}) => ({ id: 'u_mw', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_mw', rev: 1, source, timeframes: ['M'], ...more }, outputs: keys.map((key) => ({ key, type: 'line' })) })
const D = def(SRC, [...FIELDS, 'two', 'ma'])
const chart = (tf, more) => ({ tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, ...more })
const run = (d, bars, ctx) => { const cols = computeFor(d, bars, {}, ctx); expect(columnErrors(cols)).toEqual({}); return cols }
const held = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })
const notes = (d, cols) => externalReadNotices(d, cols).map((n) => n.code)

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe("bar.tf('M', …) on a weekly chart", () => {
  for (const stamp of ['last', 'first']) {
    it(`⭐⭐ THE CASE, weeks dated their ${stamp} day: every field is the calendar month's, as the daily chart shows on the week's last day`, () => {
      const W = weekly(DAILY, stamp)
      const cols = run(D, W, chart('W', { intrabarDays: DAILY }))
      const day = run(D, DAILY, chart('D'))
      let read = 0, averaged = 0
      W.forEach((b, i) => {
        const last = lastDay(b.t), j = DAYS.indexOf(last)
        for (const f of FIELDS) {
          const got = vals(cols[f])[i]
          expect(got, `${b.t} ${f} as the daily chart`).toBe(vals(day[f])[j])
          if (got !== null) { read += 1; expect(got, `${b.t} ${f}`).toBe(byHand(DAILY, last, f)) }
        }
        const two = vals(cols.two)[i]
        if (two !== null) expect(two, `${b.t} two back`).toBe(byHand(DAILY, last, 'close', 2))
        const ma = vals(cols.ma)[i]
        if (ma !== null) { averaged += 1; expect(ma, `${b.t} average`).toBeCloseTo([0, 1, 2].reduce((s, k) => s + byHand(DAILY, last, 'close', k), 0) / 3, 9) }
      })
      expect(read).toBeGreaterThan(150)
      expect(averaged).toBeGreaterThan(15)
      expect(notes(D, cols)).toEqual([])
    })
  }

  it('⭐ the days not held at all: the weeks are grouped on every bar, as before, and the indicator says so', () => {
    const W = weekly(DAILY, 'last')
    const before = run(D, W, chart('W', { intrabarDays: [] }))
    // the old rule by hand: the last week DATED inside the last finished month
    const i = W.findIndex((b) => b.t === '2026-07-10')
    expect(vals(before.close)[i]).toBe(W.find((b) => b.t === '2026-06-26').c)
    expect(vals(before.close)[i]).not.toBe(byHand(DAILY, '2026-07-10', 'close'))
    expect(notes(D, before)).toEqual([MONTHS_FROM_WEEKS])
    expect(externalReadNotices(D, before)[0].reason).toContain('AAPL')
  })

  it('⭐ the days held from a later day: older weeks are blank, never a week-grouped month beside a true one, and that is said', () => {
    const W = weekly(DAILY, 'last')
    const from = DAYS.indexOf('2026-07-06')
    const cols = run(D, W, chart('W', { intrabarDays: DAILY.slice(from) }))
    W.forEach((b, i) => {
      const got = vals(cols.close)[i]
      if (b.t < '2026-07-06') expect(got, b.t).toBeNull()
      else if (got !== null) expect(got, b.t).toBe(byHand(DAILY.slice(from), lastDay(b.t), 'close'))
    })
    expect(vals(cols.close).filter((v) => v !== null).length).toBeGreaterThan(12)
    expect(notes(D, cols)).toEqual([MONTHS_FROM_DAY])
    expect(externalReadNotices(D, cols)[0].reason).toContain('2026-07-06')
  })

  it('another symbol by month is its own calendar month, from its own days', () => {
    const d = def(`indicator({ symbols: ['SPY'], timeframes: ['M'], outputs: { s: {} }, compute(bar) { return { s: bar.symbol('SPY', 'close', 'M') } } })`,
      ['s'], { symbols: ['SPY'] })
    const W = weekly(DAILY, 'last')
    const frames = new Map([[frameKey('D', 'AAPL'), held(DAILY)], [frameKey('D', 'SPY'), held(SPY)]])
    const intra = scriptIntrabarSupplyFor(d, frames, 'AAPL', 'W')
    expect(intra.symbols.SPY).toHaveLength(DAYS.length)
    const cols = run(d, W, chart('W', { intrabarDays: intra.bars, intrabarSymbols: intra.symbols, secondary: new Map([['SPY', held(weekly(SPY, 'last'))]]) }))
    const got = vals(cols.s)
    W.forEach((b, i) => { if (got[i] !== null) expect(got[i], b.t).toBe(byHand(SPY, lastDay(b.t), 'close')) })
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(25)
    expect(notes(d, cols)).toEqual([])
  })

  it('the chart fetches the days, waits for them, and asks for them on a weekly chart only', () => {
    expect(scriptIntrabarNeeds(D, 'aapl', 'W')).toEqual(['AAPL'])
    for (const tf of ['M', 'D', '60']) expect(scriptIntrabarNeeds(D, 'AAPL', tf), tf).toEqual([])
    expect(scriptIntrabarNeeds(def(SRC, ['close'], { timeframes: ['W'] }), 'AAPL', 'W')).toEqual([])
    const inst = { instanceId: 'i1', defId: 'u_mw', visible: true, inputs: {} }
    expect(framesNeeded([inst], () => D, 'AAPL', 'W')).toEqual([{ frame: 'D', symbol: 'AAPL' }])
    expect(scriptIntrabarSupplyFor(D, new Map(), 'AAPL', 'W')).toEqual({ pending: true })
    expect(scriptIntrabarSupplyFor(D, new Map([[frameKey('D', 'AAPL'), held(DAILY)]]), 'AAPL', 'W').bars).toBe(DAILY)
    expect(scriptIntrabarSupplyFor(D, new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.UNAVAILABLE, bars: null }]]), 'AAPL', 'W').bars).toEqual([])
  })

  it('a monthly chart asked for a week refuses it by name', () => {
    const d = def(`indicator({ timeframes: ['W'], outputs: { w: {} }, compute(bar) { return { w: bar.tf('W', 'close') } } })`, ['w'], { timeframes: ['W'] })
    const months = ['2026-08-31', '2026-09-30', '2026-10-30'].map((t, i) => ({ t, o: 1, h: 2, l: 1, c: 1 + i, v: 1 }))
    const err = columnErrors(computeFor(d, months, {}, chart('M'))).w
    expect(err.message).toMatch(/'W' is not above 'M'/)
  })
})
