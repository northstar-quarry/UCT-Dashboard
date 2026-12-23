// ⭐⭐ (2026-12-22) A FORMULA'S MONTH ON A WEEKLY CHART IS THE CALENDAR MONTH: `tf(x, 'M')` is computed on the days inside each
// week, exactly as on a daily chart. ⚰️ It grouped the chart's own weeks, so a "month" ran from Friday to Friday. The script
// form is jsLaneMonthsOnWeekly.test.js; the server's twin is tests/test_formula_months_on_weekly.py, on the same days.
import { describe, it, expect } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { hostLaneColumns } from './hostLaneAsync.js'
import { MONTHS_FROM_WEEKS, MONTHS_FROM_DAY } from './monthsOnWeeks.js'
import { scriptIntrabarNeeds, scriptIntrabarSupplyFor } from './dailyReadSupply.js'
import { framesNeeded } from './useCalcFrames.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { answer } from '../builder/doorVerify/doorVerifyDrawings.js'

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
const weekly = (days, stamp = 'last') => [...new Set(days.map((b) => mondayOf(b.t)))].map((m) => {
  const w = days.filter((b) => mondayOf(b.t) === m)
  return { t: stamp === 'first' ? w[0].t : w[w.length - 1].t, o: w[0].o, h: Math.max(...w.map((b) => b.h)), l: Math.min(...w.map((b) => b.l)),
    c: w[w.length - 1].c, v: w.reduce((s, b) => s + b.v, 0) }
})
// BY HAND, none of the engine: the k-th last month finished before the month of `day`
const FOLD = { open: (m) => m[0].o, high: (m) => Math.max(...m.map((b) => b.h)), low: (m) => Math.min(...m.map((b) => b.l)),
  close: (m) => m[m.length - 1].c, volume: (m) => m.reduce((s, b) => s + b.v, 0) }
const byHand = (rows, day, src, k = 0) => {
  const before = [...new Set(rows.map((b) => b.t.slice(0, 7)))].filter((m) => m < day.slice(0, 7))
  const m = before[before.length - 1 - k]
  return m ? FOLD[src](rows.filter((b) => b.t.slice(0, 7) === m)) : null
}
const lastDay = (t) => DAYS.filter((d) => mondayOf(d) === mondayOf(t)).pop()

const ser = (name) => ({ type: 'series', name }), num = (value) => ({ type: 'num', value })
const month = (x) => ({ type: 'tf', value: 'M', args: [x] })
const doc = (ast) => ({ id: 'u_fm', name: 'f', version: 1, compute: { kind: 'ast', ast }, plots: [{ key: 'v', type: 'line' }], outputs: [{ key: 'v', type: 'line' }] })
const chart = (tf, more) => ({ tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, ...more })
const held = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })
const run = (d, bars, ctx) => { const cols = computeFor(d, bars, {}, ctx); expect(columnErrors(cols)).toEqual({}); return cols }
const only = (cols) => vals(Object.values(cols)[0])
const notes = (d, cols) => externalReadNotices(d, cols).map((n) => n.code)

describe("tf(x, 'M') on a weekly chart", () => {
  for (const stamp of ['last', 'first']) {
    it(`⭐⭐ THE CASE, weeks dated their ${stamp} day: every field is the calendar month's, as the daily chart shows on the week's last day`, () => {
      const W = weekly(DAILY, stamp)
      let read = 0
      for (const f of Object.keys(FOLD)) {
        const d = doc(month(ser(f)))
        const cols = run(d, W, chart('W', { intrabarDays: DAILY })), day = only(run(d, DAILY, chart('D')))
        only(cols).forEach((got, i) => {
          const last = lastDay(W[i].t)
          expect(got, `${W[i].t} ${f} as the daily chart`).toBe(day[DAYS.indexOf(last)])
          if (got !== null) { read += 1; expect(got, `${W[i].t} ${f}`).toBe(byHand(DAILY, last, f)) }
        })
        expect(notes(d, cols)).toEqual([])
      }
      expect(read).toBeGreaterThan(140)
    })
  }

  it('a three-month average is of three calendar months', () => {
    const W = weekly(DAILY)
    const got = only(run(doc(month({ type: 'call', name: 'sma', args: [ser('close'), num(3)] })), W, chart('W', { intrabarDays: DAILY })))
    got.forEach((v, i) => { if (v !== null) expect(v, W[i].t).toBeCloseTo([0, 1, 2].reduce((s, k) => s + byHand(DAILY, lastDay(W[i].t), 'close', k), 0) / 3, 9) })
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(15)
  })

  it('beside the week it is on: the week keeps its own close', () => {
    const W = weekly(DAILY)
    const got = only(run(doc({ type: 'op', name: '-', args: [ser('close'), month(ser('close'))] }), W, chart('W', { intrabarDays: DAILY })))
    got.forEach((v, i) => { if (v !== null) expect(v, W[i].t).toBeCloseTo(W[i].c - byHand(DAILY, lastDay(W[i].t), 'close'), 9) })
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(25)
  })

  it('⭐ the days not held at all: the weeks are grouped on every bar, as before, and the indicator says so', () => {
    const W = weekly(DAILY), d = doc(month(ser('close')))
    const i = W.findIndex((b) => b.t === '2026-07-10')
    for (const more of [{ intrabarDays: [] }, {}]) {
      const cols = run(d, W, chart('W', more))
      expect(only(cols)[i]).toBe(W.find((b) => b.t === '2026-06-26').c)       // the last week DATED inside June
      expect(only(cols)[i]).not.toBe(byHand(DAILY, '2026-07-10', 'close'))
      expect(notes(d, cols)).toEqual([MONTHS_FROM_WEEKS])
      expect(externalReadNotices(d, cols)[0].reason).toContain('AAPL')
    }
  })

  it('⭐ the days held from a later day: older weeks are blank, never a week-grouped month beside a true one, and that is said', () => {
    const W = weekly(DAILY), d = doc(month(ser('close')))
    const rows = DAILY.slice(DAYS.indexOf('2026-07-06'))
    const cols = run(d, W, chart('W', { intrabarDays: rows }))
    only(cols).forEach((got, i) => {
      if (W[i].t < '2026-07-06') expect(got, W[i].t).toBeNull()
      else if (got !== null) expect(got, W[i].t).toBe(byHand(rows, lastDay(W[i].t), 'close'))
    })
    expect(only(cols).filter((v) => v !== null).length).toBeGreaterThan(12)
    expect(notes(d, cols)).toEqual([MONTHS_FROM_DAY])
    expect(externalReadNotices(d, cols)[0].reason).toContain('2026-07-06')
  })

  it('⭐ a yes / no over a month that is not known is blank, never a confident no', () => {
    const W = weekly(DAILY)
    const rows = DAILY.slice(DAYS.indexOf('2026-07-06'))
    const got = only(run(doc({ type: 'op', name: '>', args: [ser('close'), month(ser('close'))] }), W, chart('W', { intrabarDays: rows })))
    W.forEach((b, i) => { if (b.t < '2026-08-03') expect(got[i], b.t).toBeNull() })
    expect(got[got.length - 1]).toBe(1)
  })

  it('another symbol by month is its own calendar month, from its own days', () => {
    const d = doc({ type: 'sym', value: 'SPY', args: [month(ser('close'))] })
    const W = weekly(DAILY)
    const intra = scriptIntrabarSupplyFor(d, new Map([[frameKey('D', 'AAPL'), held(DAILY)], [frameKey('D', 'SPY'), held(SPY)]]), 'AAPL', 'W')
    expect(intra.symbols.SPY).toHaveLength(DAYS.length)
    const cols = run(d, W, chart('W', { intrabarDays: intra.bars, intrabarSymbols: intra.symbols, secondary: new Map([['SPY', held(weekly(SPY))]]) }))
    const got = only(cols)
    W.forEach((b, i) => { if (got[i] !== null) expect(got[i], b.t).toBe(byHand(SPY, lastDay(b.t), 'close')) })
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(25)
    expect(notes(d, cols)).toEqual([])
  })

  it('the chart fetches the days, waits for them, and asks for them for a month on a weekly chart only', () => {
    const d = doc(month(ser('close')))
    expect(scriptIntrabarNeeds(d, 'aapl', 'W')).toEqual(['AAPL'])
    for (const tf of ['M', 'D', '60']) expect(scriptIntrabarNeeds(d, 'AAPL', tf), tf).toEqual([])
    expect(scriptIntrabarNeeds(doc(ser('close')), 'AAPL', 'W')).toEqual([])
    expect(scriptIntrabarNeeds(doc({ type: 'tf_live', value: 'M', args: [ser('close')] }), 'AAPL', 'W')).toEqual([])
    expect(framesNeeded([{ instanceId: 'i1', defId: 'u_fm', visible: true, inputs: {} }], () => d, 'AAPL', 'W')).toEqual([{ frame: 'D', symbol: 'AAPL' }])
    expect(scriptIntrabarSupplyFor(d, new Map(), 'AAPL', 'W')).toEqual({ pending: true })
  })

  it('a pane that hands the days is computed here, where the days are (the worker is not sent them)', () => {
    const d = doc(month(ser('close')))
    expect(hostLaneColumns(d, weekly(DAILY), {}, chart('W', { hostPane: 'p1', intrabarDays: DAILY }), () => ({}))).toBeNull()
  })

  it("the build check asks for the days, and checks the member's own chart", () => {
    const envelope = { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'r',
      ops: [{ op: 'create', name: 'x', placement: 'price', primary: 'a', outputs: [{ key: 'a', label: 'A', tree: month(ser('close')) }] }] }
    const W = weekly(DAILY), req = { lane: 'formula', envelope, bars: W, sym: 'AAPL', tf: 'W', cut: 0 }
    const first = answer(req)
    expect([first.ok, first.dailyNeeds]).toEqual([false, ['AAPL']])
    const a = answer({ ...req, dailyBars: { AAPL: DAILY }, dailyNewestFinal: true })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.columns.a[W.findIndex((b) => b.t === '2026-07-10')]).toBe(byHand(DAILY, '2026-07-10', 'close'))
  })
})
