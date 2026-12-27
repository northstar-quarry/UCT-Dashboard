// app/src/components/chart/engine/runtime/__tests__/requestBuiltUp.test.js
//
// ⭐⭐⭐ ENGINE 135 — A REQUEST OF A VALUE THE SCRIPT BUILDS UP (`pineRuntimeFrontend.js::requestSlice`).
//
// Pine works the script out again on the requested bars. So the answer is known without a formula of ours: the same script,
// pasted on a chart of those bars, plots it. Every row below is that comparison, bar for bar, at the chart's own period
// (another symbol) and at the week.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const CHART = walk(3, 220)
const SPY = walk(5, 220)
const weekOf = (t) => { const d = new Date(`${t}T00:00:00Z`); return Math.floor((d.getTime() / 86400000 + 3) / 7) }
const WEEKS = []
CHART.forEach((b, i) => {
  const last = WEEKS[WEEKS.length - 1]
  if (last && last.k === weekOf(b.t)) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v += b.v; last.end = i } else WEEKS.push({ ...b, k: weekOf(b.t), end: i })
})
// (the loop is what puts the script on the lane that runs it bar by bar)
const script = (v, lines) => [`//@version=${v}`, v < 5 ? 'study("o")' : 'indicator("o")', 'float k__ = 0', 'for i__ = 0 to 1', '    k__ := k__ + i__', ...lines, 'plot(k__)'].join('\n')
const same = (got, want, at) => {
  let seen = 0
  want.forEach((w, i) => {
    const g = got[at ? at(i) : i]
    if (Number.isFinite(w)) { seen += 1; expect(Math.abs(g - w), `bar ${i}: ${g} for ${w}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(w))) } else expect(Number.isFinite(g), `bar ${i}: ${g} for none`).toBe(false)
  })
  expect(seen).toBeGreaterThan(20)
}
const SPYTF = { 4: 'security("SPY", timeframe.period, ', 5: 'request.security("SPY", timeframe.period, ', 6: 'request.security("SPY", timeframe.period, ' }
const check = (lines, expr, v = 5) => {
  const direct = paste(script(v, [...lines, `x__ = ${expr}`, 'plot(x__)']), { bars: SPY })
  expect(direct.ok, direct.reason).toBe(true)
  const asked = paste(script(v, [...lines, `x__ = ${SPYTF[v]}${expr})`, 'plot(x__)']), { bars: CHART, supply: { SPY } })
  expect(asked.ok, asked.reason).toBe(true)
  expect(asked.errors).toEqual({})
  expect(asked.def.compute.kind).toBe('runtime')
  same(asked.plots[0], direct.plots[0])
  const own = SPYTF[v].replace('"SPY"', 'syminfo.tickerid').replace('timeframe.period', '"W"')
  const week = paste(script(v, [...lines, `x__ = ${own}${expr})`, 'plot(x__)']), { bars: CHART })
  const inWeeks = paste(script(v, [...lines, `x__ = ${expr}`, 'plot(x__)']), { bars: WEEKS.map(({ t, o, h, l, c, v: vol }) => ({ t, o, h, l, c, v: vol })) })
  expect(week.ok, week.reason).toBe(true)
  same(week.plots[0], inWeeks.plots[0].slice(0, -1), (i) => WEEKS[i].end)
}
const TREND = ['var float trend = na', 'up = close > nz(trend[1], close)', 'if up', '    trend := high', 'else', '    trend := math.min(nz(trend, close), low)']

describe('the lines that build a requested value run on the requested bars', () => {
  it('a `var` moved by an `if`', () => check(TREND, 'trend'))
  it('its bar before, and an average of it', () => check(TREND, 'trend[1] + ta.sma(trend, 3)'))
  it('a line under the request never reaches it, its past included (`hist-check-38` `x1`)', () => {
    const build = ['float x = 0', 'x := close > open ? close : nz(x[1])']
    const asked = paste(script(5, [...build, 'y = request.security("SPY", timeframe.period, x + nz(x[1]) * 10)', 'x := x + 1', 'plot(y)', 'plot(x)']), { bars: CHART, supply: { SPY } })
    expect(asked.ok, asked.reason).toBe(true)
    same(asked.plots[0], paste(script(5, [...build, 'plot(x + nz(x[1]) * 10)']), { bars: SPY }).plots[0])
  })
  it('a chain of values, each looked back on', () => check(['a = 0.0', 'a := nz(a[1]) * 0.9 + close * 0.1', 'b = ta.change(a)', 'c = 0.0',
    'c := nz(c[1]) + b', 'd = ta.highest(c, 4)'], 'd - c[2] + ta.ema(b, 5)'))
  it('a function that reads a value the script changes outside it (`hist-check-352`)', () => check(['var float t = 0', 'if close > open', '    t := close',
    'g(v) => v + t', 'w = 0.0', 'w := g(open)'], 'w'))
  it('several values at once', () => {
    const r = paste(script(5, [...TREND, 'n = 0', 'n := up ? nz(n[1]) + 1 : 0', '[p, q] = request.security("SPY", timeframe.period, [trend, n])', 'plot(p)', 'plot(q)']), { bars: CHART, supply: { SPY } })
    const d = paste(script(5, [...TREND, 'n = 0', 'n := up ? nz(n[1]) + 1 : 0', 'plot(trend)', 'plot(n)']), { bars: SPY })
    expect(r.ok, r.reason).toBe(true)
    same(r.plots[0], d.plots[0])
    same(r.plots[1], d.plots[1])
  })
  it('a loop, a `switch` and a tuple among them', () => check(['s = 0.0', 'for i = 0 to 3', '    s += close * (i + 1)', 'k = switch', '    close > open => 1', '    => 2',
    '[m, g, h] = ta.macd(close, 3, 6, 4)', 't = 0.0', 't := nz(t[1]) * 0.5 + s * k + h'], 't'))
  it('a drawing in a block that builds it draws nothing there', () => check(['var float e = 0.0', 'if close > open', '    e := close', '    label.new(bar_index, high, "x")'], 'e + e[1]'))
  it('a function of the script that keeps a value', () => check(['f(x) =>', '    var float acc = 0.0', '    acc := acc * 0.5 + x', '    acc', 'g = 0.0', 'g := nz(g[1]) + f(close)'], 'g + f(high)'))
  it('built-ins the request read nowhere, over a value it builds', () => {
    const base = ['a = 0.0', 'a := nz(a[1]) * 0.7 + close * 0.3']
    for (const e of ['ta.wma(a, 5) + ta.mom(a, 3)', 'ta.percentrank(a, 10)', 'ta.cci(a, 8)', 'ta.vwma(a, 6)', 'ta.linreg(a, 7, 1)', 'ta.stoch(a, high, low, 9)', 'ta.rsi(a, 5)',
      'ta.bbw(a, 9, 2)', 'ta.tsi(a, 4, 9)', 'ta.stdev(a, 6)', 'ta.barssince(a > a[1])', 'ta.valuewhen(a > a[1], close, 2)', 'ta.hma(a, 9)', 'ta.alma(a, 9, 0.85, 6)', 'ta.crossover(a, close) ? 1 : 0', 'ta.atr(5) + a']) check(base, e)
  })
  for (const [name, body] of [['a window', 'e := ta.sma(close, 3)'], ['an average', 'e := ta.ema(close, 3) + ta.rsi(high, 4)'], ['a change', 'e := ta.change(close) + ta.mom(low, 2)'],
    ['a price some bars back', 'e := close[2] - high[1]'], ['its own past', 'e := nz(e[1]) * 0.5 + close'], ['an expression some bars back', 'e := (high - low)[2] * 3'],
    ['a true range average', 'e := ta.atr(4)'], ['a function that keeps a value', 'e := f(close)'], ['a count since', 'e := ta.barssince(close > high[1])'],
    ['an extreme', 'e := ta.highest(5) - ta.lowest(low, 4)'], ['a volume average', 'e := ta.vwma(close, 3)'], ['a linear fit', 'e := ta.linreg(close, 4, 0)']]) {
    it(`${name} inside a block that runs on some bars`, () => check(['f(x) =>', '    var float acc = 0.0', '    acc := acc * 0.5 + x', '    acc', 'var float e = 0.0', 'if close > open', `    ${body}`], 'e'))
  }
  const LIST = ['var xs = array.new_float(0)', 'array.push(xs, close)', 'if array.size(xs) > 5', '    array.shift(xs)']
  for (const [name, lines, expr, v = 5] of [
    ['a list', LIST, 'array.sum(xs) + xs.get(0)'], ['a loop over a list', [...LIST, 's = 0.0', 'for x in xs', '    s += x * 2'], 's'],
    ['a list with a second name', ['var xs = array.new_float(0)', 'ys = xs', 'array.push(ys, close)', 'if array.size(ys) > 4', '    array.shift(ys)'], 'array.sum(xs)'],
    ['a list a function moves', ['var xs = array.new_float(0)', 'add(a, v) =>', '    array.push(a, v)', '    if array.size(a) > 3', '        array.shift(a)', '    0', 'z = add(xs, close)'], 'array.sum(xs)'],
    ['a matrix', ['var m = matrix.new<float>(1, 1, 0)', 'matrix.set(m, 0, 0, matrix.get(m, 0, 0) * 0.5 + close)'], 'matrix.get(m, 0, 0)'],
    ['a map', ['var map<int, float> m = map.new<int, float>()', 'm.put(int(math.floor(close)) % 3, close)'], 'nz(m.get(1))', 6],
    ['a record', ['type Pick', '    float px', '    int n', 'var Pick held = Pick.new(0.0, 0)', 'if close > held.px', '    held.px := close', '    held.n += 1'], 'held.px * 2 + held.n', 6],
    ['a record with a second name', ['type P', '    float v', 'var P a = P.new(0.0)', 'P b = a', 'b.v += close'], 'a.v', 6],
    ['a drawing kept beside it', ['var label l = na', 'e = 0.0', 'if close > open', '    l := label.new(bar_index, high, "x")', '    e := close'], 'e'],
  ]) it(`${name}`, () => check(lines, expr, v))
  it('v4', () => check(['a = 0.0', 'a := nz(a[1]) * 0.9 + close * 0.1', 'fast = ema(a, 3)', 'macd = fast - sma(a, 7)'], 'macd', 4))
  it('v6', () => check(['var int run = 0', 'if close > close[1]', '    run += 1', 'else', '    run := 0'], 'run + ta.sma(run, 2)', 6))
  it('through a function whose value is a parameter, and one that passes it on', () => {
    for (const [fn, call] of [[['w(s, src) => request.security(s, timeframe.period, src[1])'], 'w("SPY", trend)'],
      [['w(s, src) => request.security(s, timeframe.period, src[1])', 'z(e) => w("SPY", e)'], 'z(trend)']]) {
      const r = paste(script(5, [...fn, ...TREND, `plot(${call})`]), { bars: CHART, supply: { SPY } })
      expect(r.ok, r.reason).toBe(true)
      same(r.plots[0], paste(script(5, [...TREND, 'plot(trend[1])']), { bars: SPY }).plots[0])
    }
    const two = paste(script(5, ['w(s, src) => request.security(s, timeframe.period, src)', 'plot(w("SPY", close))', 'plot(w("SPY", ta.sma(high, 3)))', 'float y = 0', 'y := close', 'plot(y)']), { bars: CHART, supply: { SPY } })
    expect(two.ok, two.reason).toBe(true)
    same(two.plots[0], SPY.map((b) => b.c))
    same(two.plots[1], SPY.map((b, i) => (i < 2 ? NaN : (SPY[i - 2].h + SPY[i - 1].h + b.h) / 3)))
  })
})

describe('⛔ refused by name', () => {
  const refused = (re, ...lines) => {
    const r = paste(script(5, lines), { bars: CHART, supply: { SPY } })
    expect(r.ok).toBe(false)
    expect(JSON.stringify([r.reason, r.declined])).toMatch(re)
  }
  it('a built-in that looks back inside a block, a list, a request inside it, a name of the block', () => {
    refused(/looks back inside a loop/, 'float e = 0.0', 'for i = 0 to 2', '    e := e + ta.sma(close, 3)', 'plot(request.security("SPY", timeframe.period, e))')
    refused(/a function of the script changes `a`/, 'var a = array.new<float>()', 'add(v) =>', '    array.push(a, v)', '    0', 'z = add(close)', 'plot(request.security("SPY", timeframe.period, array.sum(a)))')
    refused(/only draws|reads the drawing/, 'var label l = na', 'e = 0.0', 'if close > open', '    l := label.new(bar_index, high, "x")', 'if na(l)', '    e := close', 'plot(request.security("SPY", timeframe.period, e))')
    refused(/read where both ask for this chart's own symbol/, 'float e = 0.0', 'e := request.security("QQQ", timeframe.period, close)', 'plot(request.security("SPY", timeframe.period, e))')
  })
})
