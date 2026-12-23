// app/src/components/chart/engine/runtime/__tests__/settledLengths.test.js
//
// ⭐⭐ ENGINE 135 — two things pasted at the member's door.
//   · `hist-check-50` (v6, NYSE:RDDT 1D, 692 bars from the listing), a reading of our own script on TradingView, every plot of it on
//     every bar: a v6 `bool` block that matches nothing is `false`, a `bool`'s past before the first bar is `false`, a function reads
//     a global worked out from state as it was at the function's call before, `ta.obv` has no value on the first bar.
//   · a length the settings, a preset or the chart's own timeframe settle before the first bar is the length written as a number:
//     each script beside its twin with the number in it.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, walk } from './memberDoorRun.js'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness/hist-check-50-rddt-1d-2026-12-22.json')
const cap = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const all = cap.source.text.replace(/\r/g, '').split('\n')
const cut = all.findIndex((l) => /^if barstate\.islast/.test(l))
const src = cut < 0 ? all : all.slice(0, cut)
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const titles = cap.study.plots.map((p) => p.title)

beforeAll(openDoor)

describe('hist-check-50', () => {
  const rows = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  it('holds every plot it was captured with', () => {
    expect(titles).toHaveLength(34)
    expect(bars).toHaveLength(692)
  })
  it.each(titles.map((t, k) => [t, k]))('%s', (title, k) => {
    const r = paste(src.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n'), { bars, tf: 'D' })
    if (title === 'x2') {   // `ticker.standard(…)` as a text: refused by name
      expect(r.ok).toBe(false)
      expect(r.reason).toMatch(/ticker\.standard/)
      return
    }
    expect(r.reason || '').toBe('')
    expect(r.errors).toEqual({})
    const at = cap.plotValues.fields.indexOf(`plot_${k}`)
    const off = []
    bars.forEach((b, i) => {
      const want = (rows.get(b.t) || [])[at] ?? NaN
      const got = r.plots[0][i]
      if (Number.isNaN(want) ? Number.isFinite(got) : !(Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)))) off.push([i, got, want])
    })
    expect(off.slice(0, 3)).toEqual([])
  })
})

const CHART = walk(3, 60)
const run = (version, lines, tf) => paste([`//@version=${version}`, version < 5 ? 'study("t")' : 'indicator("t")', ...lines].join('\n'), { bars: CHART, tf })
const values = (version, lines, tf) => {
  const r = run(version, lines, tf)
  expect(r.reason || '').toBe('')
  expect(r.errors).toEqual({})
  expect(r.plots[0].filter(Number.isFinite).length).toBeGreaterThan(20)
  return r.plots[0]
}
/** state, so the script is run bar by bar and not as columns */
const STATE = ['q = 0.0', 'q := close > open ? nz(q[1]) + 1 : nz(q[1])', 'plot(q)']
const PRESET = ["p = input.string('Fast', options = ['Fast', 'Slow'])"]

describe('a length settled before the first bar is the number it settles to', () => {
  it.each([
    ['a preset over an unset name', 5, [...PRESET, 'int n = na', "if p == 'Fast'", '    n := 5', 'else', '    n := 9', 'plot(ta.ema(close, n))'], 'plot(ta.ema(close, 5))'],
    ['two names on one line', 5, [...PRESET, 'int m = na, int n = na', "if p == 'Fast'", '    m := 7, n := 5', 'plot(ta.ema(close, n))'], 'plot(ta.ema(close, 5))'],
    ['a preset over a setting', 6, ["var string G = 'Lengths'", "p = input.string('Fast', options = ['Fast', 'Slow'], group = G)", 'n = input.int(3, group = G)', "if p == 'Fast'", '    n := 5', 'plot(ta.ema(close, n))'], 'plot(ta.ema(close, 5))'],
    ['a preset handed to a function', 6, [...PRESET, 'n = input.int(3)', "if p == 'Fast'", '    n := 5', 'g(x, simple int len) => ta.ema(x, len)', 'plot(g(close, n))'], 'plot(ta.ema(close, 5))'],
    ['a switch that gives two', 6, [...PRESET, '[n, m] = switch p', "    'Fast' => [5, 1.5]", '    => [9, 2.0]', 'plot(ta.ema(close, n) * m)'], 'plot(ta.ema(close, 5) * 1.5)'],
    ['an if that gives one', 6, ['n = if timeframe.isintraday', '    3', 'else', '    5', 'plot(ta.atr(n))'], 'plot(ta.atr(5))'],
    ['a var nothing changes', 6, ['var int FAST = 5', 'g(x, len) => ta.ema(x, len)', 'plot(g(close, FAST))'], 'plot(ta.ema(close, 5))'],
    ['fractions a round ends', 6, ['float a = 9', 'float b = 21', "if input.bool(true)", '    a := 5', 'float s = (b - a) / 10', 'g(float len) =>', '    int l = math.round(len)', '    ta.ema(close, l)', 'plot(g(a + s))'], 'plot(ta.ema(close, 7))'],
    ['worked out inside the function', 6, ['k = input.int(3)', 'g(x, t) =>', '    w = t * 2 - 1', '    ta.ema(ta.ema(x, t), w)', 'plot(g(close, k))'], 'plot(ta.ema(ta.ema(close, 3), 5))'],
    ['half of it, rounded, v4', 4, ['k = input(5)', 'f(s, len) =>', '    v = sma(sma(s, ceil(len / 2)), floor(len / 2) + 1)', '    v', 'plot(f(close, k))'], 'plot(sma(sma(close, 3), 3))'],
    ['half of it, rounded, v3', 3, ['k = input(5)', 'f(s, len) => sma(sma(s, ceil(len / 2)), floor(len / 2) + 1)', 'plot(f(close, k))'], 'plot(sma(sma(close, 3), 3))'],
    ['a test of rounded numbers', 4, ['m = input(5000)', 'n = round(m * .001) == 0 ? 1 : round(m * .001)', 'plot(ema(close, n))'], 'plot(ema(close, 5))'],
    ['a pivot of two lengths', 6, ['k = input.int(2)', 'f(int n) =>', '    ph = ta.pivothigh(n, n + 1)', '    var float last = 0.0', '    if not na(ph)', '        last := ph', '    last', 'plot(f(k))'], ['var float last = 0.0', 'ph = ta.pivothigh(high, 2, 3)', 'if not na(ph)', '    last := ph', 'plot(last)']],
    ['in a request', 6, ['k = input.int(3)', 'f(n) =>', '    r = ta.sma(close, n)', '    r', 'plot(request.security(syminfo.tickerid, "W", f(k)))'], 'plot(request.security(syminfo.tickerid, "W", ta.sma(close, 3)))'],
  ])('%s', (_, version, lines, twin) => {
    const want = values(version, [].concat(twin), 'D')
    expect(values(version, lines, 'D')).toEqual(want)
    const both = values(version, [...lines, ...STATE], 'D')
    both.forEach((x, i) => (Number.isNaN(want[i]) ? expect(x).toBeNaN() : expect(x).toBeCloseTo(want[i], 9)))
  })

  it('a preset that sets it on one choice only leaves the other without a length: refused', () => {
    const r = run(5, [...PRESET, 'int n = na', "if p == 'Slow'", '    n := 5', 'plot(ta.ema(close, n))', ...STATE], 'D')
    expect(r.ok).toBe(false)
  })
  it('in a request that deviates by the sample or not, it is that length too (served since engine 142)', () => {
    const got = values(5, ['k = input.int(5)', 'z(src, n) =>', '    a = ta.sma(src, n)', '    b = ta.stdev(src, n, true)', '    (src - a) / b',
      'plot(request.security(syminfo.tickerid, "W", z(close, k)))'], 'D')
    const want = values(5, ['plot(request.security(syminfo.tickerid, "W", (close - ta.sma(close, 5)) / ta.stdev(close, 5)))'], 'D')
    expect(want.filter(Number.isFinite).length).toBeGreaterThan(5)
    got.forEach((x, i) => (Number.isNaN(want[i]) ? expect(x).toBeNaN() : expect(x).toBeCloseTo(want[i], 9)))
  })
  it('a length the bars decide is no such length', () => {
    const r = run(5, ['int n = na', 'if close > open', '    n := 5', 'g(x, len) => ta.ema(x, len)', 'plot(g(close, n))', ...STATE], 'D')
    expect(r.ok).toBe(false)
  })
})

describe('v1 to v4 `rsi(up, down)` of two series', () => {
  const parts = ['s = hlc3', 'n = input(5)', 'u = sum(volume * (change(s) <= 0 ? 0 : s), n)', 'd = sum(volume * (change(s) >= 0 ? 0 : s), n)']
  const TWIN = 'plot(100 - 100 / (1 + u / d))'
  it.each([['as columns', []], ['bar by bar', STATE]])('is `100 - 100 / (1 + up / down)`, %s', (_, more) => {
    expect(values(4, [...parts, 'plot(rsi(u, d))', ...more], 'D')).toEqual(values(4, [...parts, TWIN, ...more], 'D'))
  })
  it('and inside a function', () => {
    const f = ['f(src, len) =>', '    a = sum(volume * (change(src) <= 0 ? 0 : src), len)', '    b = sum(volume * (change(src) >= 0 ? 0 : src), len)', '    rsi(a, b)', 'plot(f(hlc3, input(5)))', ...STATE]
    const want = values(4, [...parts, TWIN], 'D')
    values(4, f, 'D').forEach((x, i) => { if (Number.isFinite(want[i])) expect(x).toBeCloseTo(want[i], 9) })
  })
  it('while a length that moves in whole numbers is refused, never read as the second series', () => {
    expect(run(4, ['n = close > open ? 5 : 9', 'plot(rsi(close, n))'], 'D').ok).toBe(false)
  })
})

describe('a text chosen by a setting', () => {
  it('is the timeframe or the session it chooses', () => {
    const f = ['is_new(res) =>', '    t = time(res)', '    change(t) != 0 ? 1 : 0']
    const more = ['h = 0.0', 'h := is_new(r) ? high : max(h[1], high)', 'plot(h)']
    const pick = ["p = input(defval='Week', title='x', options=['Day', 'Week'])", "r = p == 'Day' ? 'D' : 'W'"]
    expect(values(4, [...f, ...pick, ...more], 'D')).toEqual(values(4, [...f, "r = 'W'", ...more], 'D'))
  })
  it.each([['Day', 'D'], ['Week', 'W']])('and in a function that asks the timeframe, set to %s', (setting, tf) => {
    const f = ['turns(res) =>', '    var float held = na', '    t = time(res)', '    if na(t[1]) or t != t[1]', '        held := open', '    held']
    const got = values(5, [...f, `p = input.string('${setting}', options=['Day', 'Week'])`, "plot(turns(p == 'Day' ? 'D' : 'W'))", ...STATE], 'D')
    expect(got).toEqual(values(5, [...f, `plot(turns("${tf}"))`], 'D'))
    expect(got).not.toEqual(values(5, [...f, `plot(turns("${tf === 'D' ? 'W' : 'D'}"))`], 'D'))
  })
  it('and joined to another inside a function', () => {
    const f = ['f(string s, string d) =>', '    x = s + ":" + d', '    not na(time(timeframe.period, x))']
    expect(values(5, [...f, 'plot(f("0930-1600", "23456") ? 1 : 0)', ...STATE], 'D'))
      .toEqual(values(5, ['plot(not na(time(timeframe.period, "0930-1600:23456")) ? 1 : 0)', ...STATE], 'D'))
  })
})

describe('a pivot whose length moves, on a series with equal bars', () => {
  it('is the pivot of the length it has', () => {
    const flat = ['x = math.round(close / 4)', 'q = 0.0', 'q := nz(q[1]) + 1']
    expect(values(6, [...flat, 'n = q >= 0 ? 2 : 3', 'plot(nz(ta.pivothigh(x, 2, n)))'], 'D')).toEqual(values(6, [...flat, 'plot(nz(ta.pivothigh(x, 2, 2)))'], 'D'))
  })
})
