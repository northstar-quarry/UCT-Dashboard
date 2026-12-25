// app/src/components/chart/engine/runtime/__tests__/smallBuiltins.test.js
//
// ─── ⭐⭐⭐ SMALL BUILT-INS — A SHORTER, OLDER OR LONGER SPELLING OF SOMETHING THIS ENGINE ALREADY ANSWERS ─────────────────
//
// Each row is a form that stopped a script beside the same thing WRITTEN OUT in the forms the engine served already, and the
// rail compares the two on the run's own values, bar by bar. `weekofyear` is held against TradingView's own column. What has
// no settled rule stays refused, and the last block pins the refusals.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns, probeRuntimeProgram, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

const LF = String.fromCharCode(10)
const HARNESS = path.resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const rows = (name) => JSON.parse(fs.readFileSync(path.join(HARNESS, name), 'utf8'))
const CHART = rows('hist-check-61-rddt-1d-2026-12-22.json').bars.rows.slice(0, 90)
  .map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }
const pine = (version, lines) => [`//@version=${version}`, version >= 5 ? 'indicator("t")' : 'study("t")', ...lines].join(LF)
/** A count the script keeps itself: with it the script is a run, whatever the rest of it is. */
const COUNT = ['var k = 0', 'k := k + 1']
const run = (source, bars = CHART) => {
  resetRuntimeSessions()
  const doc = { id: 'small', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:small', outputs: { a: 0 }, source } }
  return Array.from(computeRuntimeColumns(doc, bars, ctx).a)
}
const refusal = (source) => {
  const p = probeRuntimeProgram(source)
  expect(p.ok, 'refused').toBe(false)
  return String(p.refusal.message)
}
/** `written` in v5, answered by the forms the engine had: the reference of every row. */
const same = (version, given, written) => {
  const a = run(pine(version, given))
  expect(a).toEqual(run(pine(5, written)))
  expect(a.some(Number.isFinite), 'has values').toBe(true)
  expect(new Set(a.filter(Number.isFinite)).size > 1 || written[0].startsWith('plot('), 'a line that moves, or a constant').toBe(true)
}

describe('older and longer spellings are the form written out', () => {
  const table = [
    ['v4 max of three', 4, ['plot(max(open, high[1], close[2]))'], ['plot(math.max(open, math.max(high[1], close[2])))']],
    ['v4 min of three', 4, ['plot(min(open, high[1], close[2]))'], ['plot(math.min(open, math.min(high[1], close[2])))']],
    ['v4 round to a precision', 4, ['plot(round(close, 1))'], ['plot(math.round(close * 10) / 10)']],
    ['v4 round_to_mintick', 4, ['plot(round_to_mintick(hlc3))'], ['plot(math.round_to_mintick(hlc3))']],
    ['v4 tonumber', 4, ['plot(tonumber("4") * close)'], ['plot(4 * close)']],
    ['v4 offset', 4, [...COUNT, 'plot(offset(close * k, 2))'], [...COUNT, 'x = close * k', 'plot(x[2])']],
    ['v4 offset of a sum', 4, ['plot(offset(high - low, 1) + 0)'], ['plot(high[1] - low[1])']],
    ['math.round by name', 5, ['plot(math.round(number = close, precision = 1))'], ['plot(math.round(close, 1))']],
    ['v3 interval', 3, ['plot(interval * close)'], ['plot(timeframe.multiplier * close)']],
    ['v2 friday', 2, ['plot(dayofweek == friday ? 1 : 0)'], ['plot(dayofweek == dayofweek.friday ? 1 : 0)']],
    ['second', 5, [...COUNT, 'plot(second + k)'], [...COUNT, 'plot(second(time) + k)']],
    ['math.phi', 5, ['plot(math.phi * close)'], ['plot(1.6180339887498948 * close)']],
    ['math.rphi', 5, ['plot(math.rphi * close)'], ['plot(0.6180339887498948 * close)']],
  ]
  it.each(table)('%s', (_name, version, given, written) => same(version, given, written))
  it('a function the script writes keeps its own meaning, whatever it is called', () => {
    same(4, ['max(a, b, c) => a + b + c', 'plot(max(open, high, close))'], ['plot(open + high + close)'])
    same(4, ['offset(a, b) => a * b', 'plot(offset(close, 2))'], ['plot(close * 2)'])
  })
  it('the version bounds it: a v5 script has no `offset`', () => {
    expect(probeRuntimeProgram(pine(5, [...COUNT, 'plot(offset(close, k))'])).ok).toBe(false)
  })
})

describe('weekofyear', () => {
  const doc = rows('vw-bi-weekofyear-spy-1d-2026-11-19.json')
  it('is the ISO week TradingView plots, and its past is the week of the past bar', () => {
    const at = doc.bars.rows.slice(-1700, -800)
    const bars = at.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v: v ?? 0 }))
    const column = (k) => doc.plotValues.rows.slice(-1700, -800).map((r) => r[doc.plotValues.fields.indexOf(k)])
    const weeks = run(pine(6, ['plot(weekofyear)']), bars)
    expect(weeks).toEqual(column('plot_5'))
    expect(new Set(weeks).has(53), 'a year of 53 weeks is among them').toBe(true)
    for (const [k, expr] of [['plot_6', 'weekofyear(time)'], ['plot_7', 'weekofyear(time + 3 * 86400000)'], ['plot_8', 'weekofyear(time, "UTC")'], ['plot_9', 'weekofyear(time, "Asia/Tokyo")']]) {
      expect(run(pine(6, [`plot(${expr})`]), bars), expr).toEqual(column(k))
    }
    for (const past of ['weekofyear[1]', 'weekofyear(time)[1]', 'weekofyear(time[1])']) {
      expect(run(pine(5, [`plot(${past})`]), bars).slice(1), past).toEqual(weeks.slice(0, -1))
    }
    expect(run(pine(5, [...COUNT, 'plot(k + ta.change(weekofyear))']), bars).slice(1)).toEqual(weeks.slice(1).map((w, i) => i + 2 + w - weeks[i]))
  })
})

describe('the nth value of an array', () => {
  const by = 'a = array.from(5, na, close, 1, high)'
  it('counts from zero, in order, over the values that are numbers', () => {
    const want = (n, back) => CHART.map((b) => [5, b.c, 1, b.h].sort((p, q) => (back ? q - p : p - q))[n])
    for (const n of [0, 1, 2, 3]) {
      expect(run(pine(5, [...COUNT, by, `plot(array.min(a, ${n}))`])), `min ${n}`).toEqual(want(n, false))
      expect(run(pine(5, [...COUNT, by, `plot(a.max(${n}))`])), `max ${n}`).toEqual(want(n, true))
    }
    expect(run(pine(5, [...COUNT, by, 'plot(array.min(id = a, nth = 1))']))).toEqual(want(1, false))
  })
  it('⚰️ the same call outside a run is the nth value too: it was drawn as the smallest', () => {
    openDoor()
    try {
      const at = (src) => { const d = paste(pine(5, src), { bars: CHART }); expect(d.ok, d.reason).toBe(true); return d.plots[0] }
      const got = at(['a = array.from(open, high, low, close)', 'plot(array.min(a, 1))'])
      expect(got).toEqual(CHART.map((b) => [b.o, b.h, b.l, b.c].sort((p, q) => p - q)[1]))
      expect(got).not.toEqual(at(['a = array.from(open, high, low, close)', 'plot(array.min(a))']))
    } finally { closeDoor() }
  })
  it('past the values it is the last one, na is 0, and outside the array the script stops (`Hist Check 67`)', () => {
    const at = (n, f = 'min') => run(pine(5, [...COUNT, 'a = array.from(5.0, na, 1.0, 3.0, 3.0)', `plot(array.${f}(a, ${n}))`])).at(-1)
    expect([0, 2, 3, 4, 'int(na)'].map((n) => at(n))).toEqual([1, 3, 5, 5, 1])
    expect([0, 2, 3, 4, 'int(na)'].map((n) => at(n, 'max'))).toEqual([5, 3, 1, 1, 5])
    expect(() => at(5)).toThrow(/In 'array\.min\(\)' function\. Index 5 is out of bounds, array size is 5\./)
    expect(() => at(-1, 'max')).toThrow(/In 'array\.max\(\)' function\. Index -1 is out of bounds/)
    expect(() => at(1.5)).toThrow(/is not measured/)
    expect(() => run(pine(5, [...COUNT, 'a = array.new_float(0)', 'plot(array.min(a, 0))']))).toThrow(/an array of 0.*not measured/)
  })
})

describe('texts', () => {
  it('`string(x)` hands a text back, and `string(na)` is the na text', () => {
    same(5, [...COUNT, 's = string(close > open ? "ab" : "c")', 'plot(str.length(s) + 0 * k)'], [...COUNT, 's = close > open ? "ab" : "c"', 'plot(str.length(s) + 0 * k)'])
    same(5, ['string s = string(na)', 'if close > open', '    s := "abc"', 'plot(na(s) ? 0 : str.length(s))'], ['plot(close > open ? 3 : 0)'])
    expect(run(pine(5, ['plot(str.length(string(syminfo.currency)))'])).at(-1)).toBe(3)
    expect(refusal(pine(5, [...COUNT, 'plot(str.length(string(close * k)))']))).toMatch(/casts a text or `na`/)
  })
  it('a default that is no session is a choice of text, with a list or without one (`hist-check-587`, `-589`)', () => {
    const pick = (d, more = '') => pine(5, [`s = input.session("${d}"${more})`, 'plot(s == "Top Right" ? close : 0)'])
    expect(run(pick('Top Right', ', options = ["Top Right", "Middle Right"]'))).toEqual(CHART.map((b) => b.c))
    expect(run(pick('Top Right'))).toEqual(CHART.map((b) => b.c))
    expect(run(pick('0930-1600'))).toEqual(CHART.map(() => 0))
  })
})

describe('a statement and its names', () => {
  it('a line that begins with an operator goes on from the line above', () => {
    same(5, [...COUNT, 'v = 0', 'if close > open', ' and k > 2', ' or k == 1', '    v := 5', 'plot(v)'], [...COUNT, 'v = 0', 'if close > open and k > 2 or k == 1', '    v := 5', 'plot(v)'])
  })
  it('two definitions with a different number of parameters are two functions', () => {
    same(5, ['f(a, b) => a + b', 'f(a, b, c) => f(a, b) * c', 'f() => 7', 'plot(f(open, close) * 100 + f(high, low, 5) + f())'], ['plot((open + close) * 100 + (high + low) * 5 + 7)'])
  })
  it('⚰️ two that a call tells apart by type are refused: the later one answered every call', () => {
    for (const defs of [['f(float a) => a + 1', 'f(string a) => 2.0'], ['f(int a) => 1', 'f(float a) => 2']]) {
      expect(refusal(pine(5, [...COUNT, ...defs, 'plot(f(close * k, 2))']))).toMatch(/`f` is defined twice/)
    }
    same(5, [...COUNT, 'f(float a) => a + 1', 'f(string a) => 2.0', 'plot(close + 0 * k)'], ['plot(close)']) // never called
    // ⭐ engine 153 — the one that takes as many values as the call hands (`hist-check-528`), not the one with a default to fill
    same(5, [...COUNT, 'f(a, b) => a + b', 'f(a, b, c = 5) => a * b * c', 'plot(f(close * k, 2))'], [...COUNT, 'plot(close * k + 2)'])
    same(5, ['f(int[] a) =>', '    array.get(a, 0)', 'f(float[] a) =>', '    array.get(a, 0)', 'plot(f(array.from(close, 1.0)))'], ['plot(close)'])
  })
  it('`map`, `matrix` and `input` are names a script may take', () => {
    same(5, ['int[] map = array.new_int(3, 7)', 'plot(array.get(map, 1) * close)'], ['plot(7 * close)'])
    same(4, ['string matrix = close > open ? "a" : "bb"', 'plot(str.length(matrix))'], ['plot(close > open ? 1 : 2)'])
    same(4, ['input = input("macd", options = ["macd", "signal"])', 'plot(input == "macd" ? close : 0)'], ['plot(close)'])
  })
  it('a parameter left out is the built-in it names', () => {
    same(5, ['f(x, t = timeframe.period) => t == "D" ? x : 0', 'plot(f(close))'], ['plot(close)'])
    same(5, ['f(x, int t = last_bar_time) =>', '    y = x', '    time == t ? y : 0', 'plot(f(close))'], ['plot(time == last_bar_time ? close : 0)'])
  })
  it('bar colours and level lines take the value they name, not the first argument written', () => {
    for (const line of ['barcolor(title = "B", color = close > open ? color.red : color.blue)', 'hline(title = "z", price = 0)']) {
      expect(run(pine(5, [...COUNT, 'plot(close + 0 * k)', line])), line).toEqual(CHART.map((b) => b.c))
    }
  })
})

describe('a change of something the script hands on', () => {
  it('is the number it is when every call hands over a number', () => {
    same(5, ['f(s, n) =>', '    x = ta.change(s, n)', '    x', 'plot(f(close, 2))'], ['plot(close - close[2])'])
    same(5, [...COUNT, 'plot(ta.change(close[1], 2) + 0 * k)'], ['plot(close[1] - close[3])'])
    same(3, ['src = input(title = "S", type = source, defval = close)', 'ma = ema(src, 2)', 'plot(change(ma, 2))'], ['ma = ta.ema(close, 2)', 'plot(ma - ma[2])'])
    same(4, [...COUNT, 'c = security(syminfo.tickerid, "W", close)', 'plot(change(c, 2) + 0 * k)'], ['c = request.security(syminfo.tickerid, "W", close)', 'plot(c - c[2])'])
    const f = ['f(s) =>', '    x = change(s, 2)', '    x']
    same(4, [...f, 'c = security(syminfo.tickerid, "W", close)', 'plot(f(c))'], ['c = request.security(syminfo.tickerid, "W", close)', 'plot(c - c[2])'])
    same(4, [...f, 'plot(f(ema(close, 2)))'], ['c = ta.ema(close, 2)', 'plot(c - c[2])'])
  })
  it('one call that hands over a condition leaves the other reading what it was', () => {
    expect(probeRuntimeProgram(pine(5, [...COUNT, 'f(s, n) =>', '    x = ta.change(s, n)', '    x', 'plot(f(close, 2))', 'plot(nz(f(close > open, 2)) + k)'])).ok).toBe(false)
  })
})

describe('what a function hands back', () => {
  const pushes = ['var a = array.new<float>()', 'pushF(array<float> b, float v) =>', '    b.push(v)', '    if b.size() > 2', '        b.shift()',
    'feed(array<float> b, bool c) =>', '    if c', '        pushF(b, close)']
  const P = ['type P', '    float a = 0']
  it('several values handed on whole are the values', () => {
    same(5, ['g(n) =>', '    [ta.sma(close, n), high]', 'f(n) =>', '    var q = 0', '    q += 1', '    g(n)', '[a, b] = f(3)', 'plot(a + b)'], ['plot(ta.sma(close, 3) + high)'])
    same(5, ['f(n) =>', '    ta.bb(close, n, 2)', '[a, b, c] = f(3)', 'plot(b - c)'], ['[a, b, c] = ta.bb(close, 3, 2)', 'plot(b - c)'])
    same(5, ['g(n) =>', '    [ta.sma(close, n), high]', 'f(s) => request.security(syminfo.tickerid, s, g(3))', '[a, b] = f("W")', 'plot(a + b)'], ['[a, b] = request.security(syminfo.tickerid, "W", [ta.sma(close, 3), high])', 'plot(a + b)'])
  })
  it('a helper called for its effect may end in a write to a field, or in another such helper', () => {
    same(5, [...P, 'set(P p, float v) =>', '    p.a := v', 'var p = P.new()', 'set(p, close)', 'plot(p.a)'], ['plot(close)'])
    same(5, [...P, 'set(P p, float v) =>', '    if v > 100', '        p.a := v', '    else', '        p.a := 1', 'var p = P.new()', 'set(p, close)', 'plot(p.a)'], ['plot(close > 100 ? close : 1)'])
    const got = run(pine(6, [...pushes, 'feed(a, close > open)', 'plot(a.size() > 0 ? a.get(0) : -1)']))
    const kept = []
    expect(got).toEqual(CHART.map((b) => { if (b.c > b.o) kept.push(b.c); while (kept.length > 2) kept.shift(); return kept.length ? kept[0] : -1 }))
  })
  it('and reading what it does not have is refused where it stands', () => {
    expect(refusal(pine(5, [...P, 'set(P p, float v) =>', '    p.a := v', 'var p = P.new()', 'plot(set(p, close))']))).toMatch(/ends by writing a field/)
    // (engine 144) but a function whose last `if` takes a value off its list hands that value back
    same(6, [...pushes, 'plot(nz(feed(a, close > open), -1))'], ['var a = array.new<float>()', 'x = -1.0', 'if close > open', '    a.push(close)', '    if a.size() > 2', '        x := a.shift()', 'plot(x)'])
  })
  it('a function that a script never calls, half read before it stopped, does not stop the rest', () => {
    same(5, [...COUNT, 'g(src, n) =>', '    float m = src[n]', '    for i = n to 4', '        m := math.max(m, src[i])', '    [m, n]',
      'f(src, len) =>', '    [h, _] = g(high, 2)', '    ta.sma(src, len) + h', 'plot(f(close, 3) + 0 * k)'], ['plot(ta.sma(close, 3) + math.max(high[2], high[3], high[4]))'])
  })
})

describe('a function whose last line makes a drawing hands that drawing back', () => {
  beforeAll(openDoor)
  afterAll(closeDoor)
  const live = (lines) => {
    const d = paste(pine(5, [...COUNT, 'var u = array.new<float>()', 'u.push(close)', ...lines, 'plot(u.size())']), { bars: CHART })
    expect(d.ok, d.reason).toBe(true)
    expect(d.objects.status).toBe('ok')
    return d.objects.live.map(({ family, createdBar, props }) => ({ family, createdBar, props }))
  }
  const L = 'line.new(bar_index - 1, y, bar_index, y'
  const eq = (a, b) => { const x = live(a); expect(x.length).toBeGreaterThan(0); expect(x).toEqual(live(b)) }
  it('kept in a name and changed there', () => {
    const use = ['var line z = na', 'if k % 5 == 0', '    z := f(close)', '    line.set_width(z, 3)']
    eq(['f(y) =>', `    ${L})`, ...use], ['f(y) =>', `    l = ${L})`, '    l', ...use])
  })
  it('put in an array and deleted from it', () => {
    const use = ['var ls = array.new<line>()', 'if k % 5 == 0', '    array.push(ls, f(close))', 'if array.size(ls) > 3', '    line.delete(array.shift(ls))']
    eq(['f(y) =>', `    ${L})`, ...use], ['f(y) =>', `    l = ${L})`, '    l', ...use])
    expect(live(['f(y) =>', `    ${L})`, ...use])).toHaveLength(3)
  })
  it('made in an `if`: no drawing where no arm runs', () => {
    const use = ['q = f(close)', 'line.delete(q[1])']
    eq(['f(y) =>', '    if k % 5 == 0', `        ${L})`, ...use], ['f(y) =>', '    line z = na', '    if k % 5 == 0', `        z := ${L})`, '    z', ...use])
    eq(['f(y) =>', '    if y > open', `        ${L})`, '    else', `        ${L}, width = 4)`, ...use],
      ['f(y) =>', '    line z = na', '    if y > open', `        z := ${L})`, '    else', `        z := ${L}, width = 4)`, '    z', ...use])
  })
  it('a helper that ends by changing one, through another, has nothing to hand back', () => {
    const two = ['g(line l) =>', '    line.set_width(l, 3)', 'f(line l) =>', '    line.set_color(l, color.red)', '    g(l)']
    eq([...two, 'if k % 5 == 0', `    f(line.new(bar_index - 1, close, bar_index, close))`], ['if k % 5 == 0', '    line.new(bar_index - 1, close, bar_index, close, color = color.red, width = 3)'])
    const read = paste(pine(5, [...COUNT, 'var u = array.new<float>()', 'u.push(close)', ...two, 'q = f(line.new(bar_index - 1, close, bar_index, close))', 'plot(na(q) ? 1 : u.size())']), { bars: CHART })
    expect(read.ok).toBe(false)
    expect(JSON.stringify(read.declined)).toContain('`f` ends in a drawing')
  })
})
