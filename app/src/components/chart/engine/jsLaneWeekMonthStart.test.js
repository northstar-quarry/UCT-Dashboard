// ⭐⭐ (2026-12-22, dev ask multi_timeframe-D004 "draw the most recent confirmed weekly pivot high and low") THE START OF A
// FINISHED WEEK OR MONTH: bar.tf('W' | 'M', 'time' | 'day', k) is the calendar start (Monday, or the 1st) of the period
// whose values bar.tf('W' | 'M', src, k) reads. ⚰️ The build read bar.tf('W', 'time') and stopped: a date was read on 'D' only.
// The server's twin is tests/test_script_lane_week_month_start.py, on the same days and the same by-hand answers.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, periodStartMs } from './scriptColumns'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { parseReadKey } from './jsLane/scriptReads.js'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString().slice(0, 10))
// Mon 2026-06-29 to Wed 2026-12-09: Labor Day (Mon Sep 7) and Thanksgiving closed; Aug 1 is a Saturday, Nov 1 a Sunday
const DAYS = []
for (let d = Date.UTC(2026, 5, 29); d <= Date.UTC(2026, 11, 9); d += 86400000) {
  const wd = new Date(d).getUTCDay(), t = iso(d)
  if (wd !== 0 && wd !== 6 && !['2026-09-07', '2026-11-26'].includes(t)) DAYS.push(t)
}
const DAILY = DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j, l: 98 + j, c: 101 + j * 1.25, v: 5000 + j }))
// BY HAND, none of the engine: a day's Monday by stepping back to it, and its month's 1st
const startOf = { W: (t) => { let d = Date.parse(t); while (new Date(d).getUTCDay() !== 1) d -= 86400000; return iso(d) }, M: (t) => `${t.slice(0, 8)}01` }
const byHand = (code, day, k, days = DAYS) => {
  const starts = [...new Set(days.filter((t) => startOf[code](t) < startOf[code](day)).map(startOf[code]))]
  const s = starts[starts.length - 1 - k] ?? null
  const last = s && days.filter((t) => startOf[code](t) === s).pop()
  return { start: s, close: last ? DAILY[DAYS.indexOf(last)].c : null }
}
const SRC = (code) => `indicator({ timeframes: ['${code}'], outputs: { t0: {}, t2: {}, c0: {}, c2: {}, far: {}, d1: {} }, compute(bar) {
  const day = bar.tf('${code}', 'day', 1)
  return { t0: bar.tf('${code}', 'time'), t2: bar.tf('${code}', 'time', 2), c0: bar.tf('${code}', 'close'), c2: bar.tf('${code}', 'close', 2),
    far: bar.tf('${code}', 'time', 60), d1: day === null ? null : Number(day.replace(/-/g, '')) } } })`
const def = (source, code, outputs = ['t0', 't2', 'c0', 'c2', 'far', 'd1']) => ({ id: `u_wm${code}`, name: 'js', version: 1,
  compute: { kind: 'script', fn: `script:u_wm${code}`, rev: 1, source, timeframes: [code] }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
const chart = (tf, more) => ({ tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, ...more })
const run = (code, bars, ctx) => {
  const cols = computeFor(def(SRC(code), code), bars, {}, ctx)
  expect(columnErrors(cols)).toEqual({})
  return Object.fromEntries(['t0', 't2', 'c0', 'c2', 'far', 'd1'].map((k) => [k, vals(cols[k])]))
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe("bar.tf('W' | 'M', 'time' | 'day', k)", () => {
  for (const code of ['W', 'M']) {
    it(`⭐⭐ THE CASE, ${code} on a daily chart: on every bar, the start of the period whose close the same read gives`, () => {
      const r = run(code, DAILY, chart('D'))
      let dated = 0
      DAYS.forEach((day, i) => {
        for (const [t, c, k] of [['t0', 'c0', 0], ['t2', 'c2', 2]]) {
          const want = byHand(code, day, k)
          // the first period is not whole on a chart whose history may start inside it: no close there, and no date
          if (r[c][i] === null) { expect(r[t][i], `${day} ${t}`).toBeNull(); continue }
          dated += 1
          expect(iso(r[t][i]), `${day} ${t}`).toBe(want.start)
          expect(r[c][i], `${day} ${c}`).toBe(want.close)
          expect(r[t][i]).toBeLessThan(Date.parse(day))                   // a finished one: never the bar's own
        }
        expect(r.far[i]).toBeNull()                                         // beyond the history: no value
      })
      expect(dated).toBeGreaterThan(DAYS.length)
    })
  }
  it('⭐ a week whose Monday was a holiday starts on that Monday; a month whose 1st was a weekend on the 1st', () => {
    const w = run('W', DAILY, chart('D')), m = run('M', DAILY, chart('D'))
    const at = (t) => DAYS.indexOf(t)
    expect(DAYS).not.toContain('2026-09-07')
    expect(iso(w.t0[at('2026-09-14')])).toBe('2026-09-07')
    expect(iso(w.t0[at('2026-09-11')])).toBe('2026-08-31')                 // and it is not read before that week is over
    expect(iso(m.t0[at('2026-09-01')])).toBe('2026-08-01')
    expect(iso(m.t0[at('2026-12-01')])).toBe('2026-11-01')
    expect(w.d1[at('2026-09-21')]).toBe(20260907)                           // 'day', one week further back
  })
  it('⛔ nothing from the future: a chart that ends on any day reads what the longer one read there', () => {
    const whole = run('W', DAILY, chart('D'))
    for (const n of [40, 48, 49, 50, 51, 52, 53, 90]) {
      resetScriptColumns()
      const r = run('W', DAILY.slice(0, n), chart('D'))
      expect([r.t0, r.t2, r.d1], String(n)).toEqual([whole.t0.slice(0, n), whole.t2.slice(0, n), whole.d1.slice(0, n)])
    }
  })
  it('⭐ below a day it is read off the daily bars, however few sessions the chart holds; without them there is no date', () => {
    const last = DAYS.slice(-6), five = []
    for (const d of last) for (let k = 0; k < 12; k += 1) five.push({ t: Date.parse(`${d}T15:00:00Z`) / 1000 + k * 300, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })
    for (const code of ['W', 'M']) {
      const d = def(SRC(code), code)
      const frames = new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: DAILY, newestBarIsForming: false }]])
      const daily = dailyReadSupplyFor(d, frames, 'AAPL', '5', {})
      expect(daily && daily.frame).toBeTruthy()
      resetScriptColumns()
      const r = run(code, five, chart('5', { extended: true, dailyFrame: daily.frame }))
      five.forEach((_, i) => {
        const day = last[Math.floor(i / 12)]
        expect([iso(r.t0[i]), r.c0[i]]).toEqual([byHand(code, day, 0).start, byHand(code, day, 0).close])
        expect([iso(r.t2[i]), r.c2[i]]).toEqual([byHand(code, day, 2).start, byHand(code, day, 2).close])
      })
      resetScriptColumns()
      const none = run(code, five, chart('5', { extended: true }))
      expect([...none.t0, ...none.t2, ...none.d1].every((v) => v === null)).toBe(true)
    }
  })
  it('on a chart of the same timeframe it is the bar\'s own period, as its values are: a bar stamped Friday starts Monday', () => {
    const weekly = ['2026-08-28', '2026-09-04', '2026-09-11', '2026-09-18'].map((t, j) => ({ t, o: 1 + j, h: 3 + j, l: 1, c: 2 + j, v: 9 }))
    const r = run('W', weekly, chart('W'))
    expect(r.t0.map(iso)).toEqual(['2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14'])
    expect(r.t2.map(iso)).toEqual([null, null, '2026-08-24', '2026-08-31'])
    expect(r.c0).toEqual([2, 3, 4, 5])
  })
  it('the build that stopped runs, and a new week is where the date changes', () => {
    const src = `indicator({ timeframes: ['W'], outputs: { n: {} }, compute(bar) { const s = bar.state, t = bar.tf('W', 'time')
      const on = s.seen === true && t !== s.t; s.t = t; s.seen = true; return { n: on ? 1 : 0 } } })`
    const cols = computeFor(def(src, 'W', ['n']), DAILY, {}, chart('D'))
    expect(columnErrors(cols)).toEqual({})
    const marks = DAYS.filter((_, i) => vals(cols.n)[i] === 1)
    expect(marks.length).toBeGreaterThan(15)
    for (const t of marks) expect(t).toBe(DAYS.find((d) => startOf.W(d) === startOf.W(t)))      // the first session of its week
  })
})

describe('the key, the start, and what is still refused', () => {
  it('the key is the chart\'s own symbol, on W or M, wherever the timeframe is declared', () => {
    expect(parseReadKey('|W|time|3')).toEqual({ base: '|W|close', sym: '', tf: 'W', field: 'time', back: 3, start: true })
    expect(parseReadKey('|M|time')).toMatchObject({ base: '|M|close', back: 0, start: true })
    expect([parseReadKey('SPY|W|time'), parseReadKey('|D|time'), parseReadKey('|60|time')]).toEqual([null, null, null])
  })
  it('a day\'s Monday and its 1st, over a year\'s end; no day, no start', () => {
    expect(['2027-01-01', '2026-09-07', '2026-09-13'].map((d) => iso(periodStartMs(d, 'W')))).toEqual(['2026-12-28', '2026-09-07', '2026-09-07'])
    expect(iso(periodStartMs('2026-11-30', 'M'))).toBe('2026-11-01')
    expect(periodStartMs(null, 'W')).toBeNaN()
  })
  it('⛔ without its timeframe declared it is refused, and a check run (no reads) has none', async () => {
    const bad = columnErrors(computeFor({ ...def(SRC('W'), 'W'), compute: { ...def(SRC('W'), 'W').compute, timeframes: ['M'] } }, DAILY, {}, chart('D')))
    expect(Object.keys(bad).length).toBeGreaterThan(0)
    const r = runScript(await loadSandbox(), SRC('W'), { bars: DAILY })
    expect(vals(r.columns.t0).every((v) => v === null)).toBe(true)
  })
})
