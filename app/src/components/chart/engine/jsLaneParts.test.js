// ⭐⭐⭐ (2026-12-12) THE READY-MADE PARTS OF A JAVASCRIPT INDICATOR: `bar.day`, `bar.ta.support(n)` / `resistance(n)`, `bar.size`
// and `bar.pct` (`jsLane/prelude.js::__parts`). Their values on eight charts are the shared fixture's, worked out by
// brute force from the definitions in Python (`tests/_js_parts_oracle.py`); the server reproduces the same file
// (`tests/test_script_lane_parts.py`). The rest is worked out by hand here.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const ROOT = path.resolve(process.cwd(), '..')
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'))
const FX = read('tests/fixtures/js_parts_parity.json')
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (source, bars, inputs = {}) => { const r = runScript(Q, source, { bars, inputs }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }
const bar = (t, c = 100, over = {}) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10, ...over })
const DAYS = Array.from({ length: 12 }, (_, i) => bar(`2026-06-${String(i + 1).padStart(2, '0')}`, 100 + i))

describe('on every chart, the definition\'s own value', () => {
  it.each(Object.keys(FX.cases))('%s', (name) => {
    const c = FX.cases[name]
    const r = run(FX.source, c.chart_bars)
    for (const [k, want] of Object.entries(c.columns)) {
      const got = Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
      const at = got.findIndex((v, i) => (v === null) !== (want[i] === null) || (v !== null && Math.abs(v - want[i]) > 1e-9))
      expect(at < 0 ? null : `${k} on bar ${at}: ${got[at]}, the definition gives ${want[at]}`).toBe(null)
    }
  })
})

describe('bar.day', () => {
  it('on a daily chart today is the bar itself, and the day before the bar before it', () => {
    const r = run('indicator({ outputs: { l: {}, h: {}, p: {} }, compute(bar) { return { l: bar.day.low - bar.low, h: bar.day.high - bar.high, p: bar.day.prevLow } } })', DAYS)
    expect([...r.columns.l, ...r.columns.h].every((v) => v === 0)).toBe(true)
    expect(Array.from(r.columns.p).slice(1)).toEqual(DAYS.slice(0, -1).map((b) => b.l))
  })
  it('knows each 13:00 close of the exchange\'s calendar, and no other', () => {
    const cal = read('app/src/lib/marketClock/market_calendar.json')
    const closed = new Set(cal.holidays.map((h) => h.date))
    const open = []
    for (let d = Date.UTC(2000, 0, 3); d <= Date.parse(cal.horizon); d += 86400000) {
      const day = new Date(d).toISOString().slice(0, 10)
      if (![0, 6].includes(new Date(d).getUTCDay()) && !closed.has(day)) open.push(day)
    }
    const half = open.map((d) => (cal.early_closes.some((e) => e.date === d) ? 1 : 0))
    const r = run('indicator({ outputs: { x: {} }, compute(bar) { return { x: __parts.closeMinute(bar.session.day) === 780 } } })', open.map((d) => bar(d)))
    expect(Array.from(r.columns.x)).toEqual(half)
    expect(half.filter(Boolean).length).toBe(cal.early_closes.length)
  })
  it('a label says which day it shows: nothing for today, the date before the open', () => {
    const at = (d, h, m) => Date.UTC(2026, 11, d, h + 5, m) / 1000
    const src = `indicator({ outputs: { x: {} }, compute(bar) { bar.label('a' + bar.index, bar.index, 1, 'LOD' + bar.day.tag); return { x: bar.day.low } } })`
    const r = run(src, [bar(at(11, 9, 30), 50), bar(at(11, 10, 0), 48), bar(at(14, 8, 0), 40), bar(at(14, 9, 30), 60)])
    expect(r.drawings.map((d) => d.props.text)).toEqual(['LOD', 'LOD', 'LOD (Dec 11)', 'LOD'])
    expect(Array.from(r.columns.x)).toEqual([49, 47, 47, 59])
  })
  it('a later bar never changes an earlier one\'s', () => {
    const c = FX.cases['30 minutes, extended hours, a half day']
    const whole = run(FX.source, c.chart_bars)
    for (const cut of [20, 47, 61, 90]) {
      const part = run(FX.source, c.chart_bars.slice(0, cut))
      for (const k of Object.keys(c.columns)) expect(Array.from(part.columns[k]), `${k} at ${cut}`).toEqual(Array.from(whole.columns[k]).slice(0, cut))
    }
  })
})

describe('support and resistance', () => {
  it('asked on the last bar only, or inside an `if`, they are what they are asked on every bar', () => {
    const c = FX.cases.daily
    const r = run('indicator({ outputs: { x: {}, y: {} }, compute(bar) { return bar.isLast ? { x: bar.ta.support(3), y: bar.ta.resistance(3) } : {} } })', c.chart_bars)
    expect([Array.from(r.columns.x).pop(), Array.from(r.columns.y).pop()]).toEqual([c.columns.s3.at(-1), c.columns.r3.at(-1)])
  })
  it('⛔ a count that is not a whole number of bars is said', () => {
    for (const n of ['0', '1.5', '"5"']) expect(() => run(`indicator({ outputs: { x: {} }, compute(bar) { return { x: bar.ta.support(${n}) } } })`, DAYS)).toThrow(/whole number of bars/)
  })
})

describe('bar.pct', () => {
  it('is nothing, never 0, where there is no whole', () => {
    const r = run('indicator({ outputs: { a: {}, b: {}, c: {} }, compute(bar) { return { a: bar.pct(1, 4), b: bar.pct(1, 0), c: bar.pct(null, 5) } } })', DAYS)
    expect(['a', 'b', 'c'].map((k) => (Number.isFinite(r.columns[k][0]) ? r.columns[k][0] : null))).toEqual([25, null, null])
  })
})

describe('bar.size', () => {
  const size = (o) => { const v = run(`indicator({ outputs: { x: {} }, compute(bar) { return { x: bar.size(${o}) } } })`, [bar('2026-06-01', 50)]).columns.x[0]; return Number.isFinite(v) ? v : null }
  it.each([
    ['1% of 100,000 at risk, 2 a share', '{ account: 100000, riskPct: 1, stop: 48 }', 500],
    // ⭐⭐ (2026-12-21, set N N602 / N435 / N506) the risk count is the answer; the account's buying power only when asked
    ['THE CASE: a tight stop sizes above the account, and is not cut to it', '{ account: 100000, riskPct: 1, stop: 49.9 }', 10000],
    ['three risk levels are three counts (0.25%)', '{ account: 100000, riskPct: 0.25, stop: 49.9 }', 2500],
    ['three risk levels are three counts (0.5%)', '{ account: 100000, riskPct: 0.5, stop: 49.9 }', 5000],
    ['cap: true is never more than the account buys', '{ account: 100000, riskPct: 1, stop: 49.9, cap: true }', 2000],
    ['CONTROL: cap: true leaves a count the account can buy alone', '{ account: 100000, riskPct: 1, stop: 48, cap: true }', 500],
    ['cap: false is the risk count alone (2026-12-20, set N N506)', '{ account: 100000, riskPct: 1, stop: 49.9, cap: false }', 10000],
    ['a given entry', '{ account: 100000, riskPct: 1, entry: 60, stop: 48 }', 83],
    ['a short', '{ account: 100000, riskPct: 1, stop: 52.5, side: "short" }', 400],
    ['a whole number a rounding error away', '{ account: 1000000, riskPct: 0.1, entry: 50.1, stop: 50 }', 10000],
    ['too little to risk for one share', '{ account: 100, riskPct: 1, stop: 40 }', 0],
    ['a stop above a long\'s entry', '{ account: 100000, riskPct: 1, stop: 51 }', null],
    ['a stop at the entry', '{ account: 100000, riskPct: 1, stop: 50 }', null],
    ['a stop below a short\'s entry', '{ account: 100000, riskPct: 1, stop: 49, side: "short" }', null],
    ['a stop not known yet', '{ account: 100000, riskPct: 1, stop: null }', null],
    ['no account', '{ account: 0, riskPct: 1, stop: 48 }', null],
  ])('%s', (_name, o, want) => expect(size(o)).toBe(want))
})

describe('⛔ nothing older moves', () => {
  it('a three-cell row of `bar.table` is three cells, as it was', () => {
    const r = run(`indicator({ outputs: { x: {} }, compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [['Size', 100, 'shares']]); return { x: 1 } } })`, DAYS)
    expect(r.drawings[0].cells.map((c) => c.props.text)).toEqual(['Size', '100', 'shares'])
  })
  it('a script that gives `bar` one of these names keeps its own', () => {
    const r = run(`indicator({ outputs: { a: {}, b: {}, c: {} }, compute(bar) {
      if (bar.isFirst) { bar.day = { low: 7 }; bar.size = 3; bar.ta.support = function () { return 9 } }
      return { a: bar.day.low, b: bar.size, c: bar.ta.support(1) } } })`, DAYS)
    expect(['a', 'b', 'c'].map((k) => Array.from(r.columns[k]).at(-1))).toEqual([7, 3, 9])
  })
  it('its own top-level names, and the names it counts on `bar`, are as before', () => {
    const r = run(`const day = 5, size = 6; function support() { return 8 } function rows() { return 1 } let pct = 2
      indicator({ outputs: { a: {}, n: {} }, compute(bar) { return { a: day + size + support() + rows() + pct,
        n: Object.keys(bar).concat(Object.keys(bar.ta)).filter((k) => ['day', 'size', 'pct', 'rows', 'support', 'resistance'].includes(k)).length } } })`, DAYS)
    expect([r.columns.a[0], r.columns.n[0]]).toEqual([22, 0])
  })
})
