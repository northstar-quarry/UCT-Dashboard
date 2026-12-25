// app/src/components/chart/engine/runtime/__tests__/engine153Forms.test.js
//
// ENGINE 153 — FORMS PUBLISHED SCRIPTS WRITE that stopped the whole script. Each row is drawn beside the same thing written the long
// way round; `hist-check-528` and `-529` hold the ones TradingView was asked about.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

beforeAll(openDoor)
afterAll(closeDoor)

const BARS = walk(23, 160)
const V6 = '//@version=6\nindicator("t", overlay = true, max_lines_count = 500)'
const drawn = (body, head) => {
  const r = paste(`${head}\n${body}`, { bars: BARS })
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  expect(row, 'the row is drawn').toBeTruthy()
  return Array.from(r.cols[row.key], (v) => (Number.isFinite(v) ? v : null))
}
const same = (rows) => it.each(rows)('%s', (_, written, long, head = V6, longHead = head) => {
  const want = drawn(long, longHead)
  expect(new Set(want).size, 'the row moves').toBeGreaterThan(1)
  expect(drawn(written, head)).toEqual(want)
})
const out = (x) => `plot(${x}, title = "out")`

describe('two functions of one name are told apart by what a call hands them', () => {
  const AVG = 'avg(float s, simple int n, series bool c, simple bool k = true) =>\n    var float e = 0.0\n    if c\n        e := s * n\n    k ? e : -e\n'
    + 'avg(float s, simple int n, simple string tf, simple bool k = true) =>\n    bool c = timeframe.change(tf)\n    avg(s, n, c, k) + 1\n'
  const LONG = 'one(float s, simple int n, series bool c, simple bool k = true) =>\n    var float e = 0.0\n    if c\n        e := s * n\n    k ? e : -e\n'
  same([
    ['a text and a condition', `${AVG}t = input.timeframe("M", "T")\n${out('avg(close, 3, t, false) + avg(close, 2, close > open)')}`,
      `${LONG}${out('one(close, 3, timeframe.change("M"), false) + 1 + one(close, 2, close > open)')}`],
    ['by how many they take, defaults counted', `f(float s, float m, float n, bool r = true) => r ? s - m : n\nf(float s, string t) => t == "a" ? s : -s\n${out('f(close, 1, 2) + f(high, "b")')}`,
      out('close - 1 - high')],
    ['a colour and a number', `k(float x) => x\nk(color x) => 7.0\n${out('k(color.red) + k(close)')}`, out('7 + close')],
    ['a named argument picks its own', `f(float s, float n) => s + n\nf(float s, bool up) => up ? s : -s\n${out('f(high, up = close > open) + f(low, n = 2)')}`,
      out('(close > open ? high : -high) + low + 2')],
  ])
  // `hist-check-528` and `-530`: the same answers whichever is written first
  const wide = 'f(float s = close, float n = 9) => s * 3 + n\n'
  const lone = 'f(float s) => s * 2\n'
  const whole = 'g(int x) => 1.0\n'
  const part = 'g(float x) => 2.0\n'
  same([
    ['no default left to fill, written second', `${wide}${lone}${out('f(close) + f(high, 5) + f(n = 5)')}`, out('close * 2 + (high * 3 + 5) + (close * 3 + 5)')],
    ['no default left to fill, written first', `${lone}${wide}${out('f(close) + f(high, 5) + f()')}`, out('close * 2 + (high * 3 + 5) + (close * 3 + 9)')],
    ['a whole number, written second', `${part}${whole}${out('g(bar_index / 2) * 10 + g(close) + g(5) * 100 + close')}`, out('112 + close')],
    ['a whole number, written first', `${whole}${part}${out('g(bar_index + 1) * 10 + g(close * 1) + g(5.0) * 100 + close')}`, out('212 + close')],
    ['a parameter with no type beside one that has', `e(s) => s * 2\ne(float s = close, float n = 9) => s * 3 + n\n${out('e(close) + e(high, 2)')}`, out('close * 2 + (high * 3 + 2)')],
    ['the types a script\'s names are given', `enum sig\n    up\n    down\nq(sig s) => s == sig.up ? 1.0 : 2.0\nq(string s) => 5.0\nx = close > open ? sig.up : sig.down\n${out('q(x) + q("a")')}`,
      out('close > open ? 6 : 7')],
  ])
  it('a call no definition settles leaves the refusal standing', () => {
    // (a helper handed a value of a known kind is settled since engine 154: `hist-check-611`)
    const r = buildRuntimeIr(`${V6}\ng(x) =>\n    x + 1\nk(float x) => x\nk(bool x) => x ? 1.0 : 2.0\n[a, b] = ta.supertrend(3, 10)\nh(y) => k(y)\n${out('h(a) + g(close)')}`, {})
    expect(r.ok).toBe(false)
    expect(String(r.refusal ? r.refusal.message : r.message || JSON.stringify(r))).toMatch(/defined twice/)
  })
})

describe('an `if` with no `else`, and a `switch` with no default, in Pine 6', () => {
  same([
    ['whose arm makes a chart point', `pv(src, n) =>\n    if bar_index >= n\n        p = nz(src[n])\n        ok = src[n] > src\n        if ok\n            chart.point.from_time(time[n], p)\n`
      + `h = pv(high, 5)\nvar line l = na\nif not na(h)\n    l := line.new(h, chart.point.now(close), xloc = xloc.bar_time)\n${out('na(l) ? 0 : line.get_y1(l)')}`,
    `var float y = 0\nif bar_index >= 5 and high[5] > high\n    y := high[5]\n${out('y')}`],
    ['whose tuple ends in a condition', `vs(src) =>\n    if src > src[1]\n        var up = true\n        var float s = na\n        s := nz(s, src) * 0.5 + src * 0.5\n        up := src > s\n        [s, up]\n`
      + `[v, up] = vs(close)\n${out('up ? 1 : 2')}`,
    `var float s = na\nr = 2\nif close > close[1]\n    s := nz(s, close) * 0.5 + close * 0.5\n    r := close > s ? 1 : 2\n${out('r')}`],
    ['whose arms are a function\'s two values', `rg(src) =>\n    a = src * 2\n    b = src + 1\n    [a, b]\nm = bar_index % 3 == 0 ? "A" : bar_index % 3 == 1 ? "B" : "C"\n`
      + `[x, y] = switch m\n    "A" => rg(close)\n    "B" =>\n        [s, i] = rg(open)\n        [s * 2, i]\n${out('nz(x, -1) + nz(y, -2)')}`,
    out('bar_index % 3 == 0 ? close * 3 + 1 : bar_index % 3 == 1 ? open * 5 + 1 : -3')],
  ])
  same([
    ['a method that ends by writing a field, called on a record made there', `type zz\n    float p\n    int b\nvar array<zz> z = array.new<zz>(3, zz.new(0, 0))\nmethod add(zz q) =>\n    z.unshift(q)\n    if z.size() > 5\n        z.pop()\n`
      + `method upd(zz q) =>\n    z1 = z.first()\n    if q.p >= z1.p\n        z1.p := q.p\n        z1.b := q.b\nif bar_index % 10 == 5\n    zz.new(high, bar_index).add()\nelse if bar_index % 10 == 8\n    zz.new(high, bar_index).upd()\n${out('z.first().p')}`,
    `var float p = 0\nif bar_index % 10 == 5\n    p := high\nelse if bar_index % 10 == 8 and high >= p\n    p := high\n${out('p')}`],
    ['a loop at the end of a helper whose answer nothing reads', `type r\n    float top\n    bool on\nset(array<r> rows, float p) =>\n    for x in rows\n        if p > x.top\n            x.on := true\n        else if p < x.top - 1\n            x.on := false\n`
      + `var L = array.from(r.new(150, false), r.new(170, false))\nset(L, close)\n${out('(L.get(0).on ? 1 : 0) + (L.get(1).on ? 2 : 0)')}`,
    `var a = 0\nvar b = 0\na := close > 150 ? 1 : close < 149 ? 0 : a\nb := close > 170 ? 2 : close < 169 ? 0 : b\n${out('a + b')}`],
  ])
})

describe('a script\'s own method asked of every line on the chart', () => {
  same([
    ['`line.all.trimTo(…)`', `method trimTo(array<line> a, int n) =>\n    while a.size() > n\n        a.shift().delete()\nif bar_index % 5 == 0\n    line.new(bar_index, high, bar_index + 3, high)\nline.all.trimTo(5)\n${out('line.all.size()')}`,
      out('math.min(5, math.floor(bar_index / 5) + 1)')],
  ])
})

describe('older Pine', () => {
  const V3 = '//@version=3\nstudy("t")'
  const V4 = '//@version=4\nstudy("t")'
  const V1 = 'study("t")'
  same([
    ['`switch` is a name in version 3', `switch = input(true, title = "s")\n${out('switch ? close : open')}`, `sw = input(true, title = "s")\n${out('sw ? close : open')}`, V3],
    ['and in version 4, given a value in a block', `switch = 0\nswitch := close > open ? 1 : nz(switch[1])\n${out('switch + close')}`, `sw = 0\nsw := close > open ? 1 : nz(sw[1])\n${out('sw + close')}`, V4],
    ['the week\'s own time, in a script that names no version (which reads the whole week from its first day)', `s = security(tickerid, "W", time)\nv = iff(change(s), volume, v[1] + volume)\n${out('v')}`,
      `s = security(syminfo.tickerid, "W", time, lookahead = barmerge.lookahead_on)\nv = 0.0\nv := change(s) != 0 ? volume : v[1] + volume\n${out('v')}`, V1, V4],
    ['a text chosen by `iff`', `u = iff(close > open, "up", "down")\n${out('u == "up" ? 1 : 2')}`, out('close > open ? 1 : 2'), V4],
  ])
})

describe('a past that begins with a number', () => {
  same([
    ['`c[2 + t]` in a function, and in a block', `b(t, c) => c[2 + t]\nx = 0.0\nif close > open\n    x := b(1, high)\n${out('b(0, close) + x')}`,
      `b(t, c) => c[t + 2]\nx = 0.0\nif close > open\n    x := b(1, high)\n${out('b(0, close) + x')}`],
    ['`close[1 + 1]` and `close[-1 + 3]`', out('close[1 + 1] - open[-1 + 3]'), out('close[2] - open[2]')],
    ['`high[1 + n]`, counted bar by bar', `n = ta.barssince(close > open)\n${out('high[1 + n]')}`, `n = ta.barssince(close > open) + 1\n${out('high[n]')}`],
  ])
  it('and one that would read a bar to come is refused', () => {
    const r = paste(`${V6}\n${out('close[-1 - 1]')}`, { bars: BARS })
    expect(r.ok).toBe(false)
    expect(r.guard).toBe('pine:offset-negative')
  })
})

describe('named values given to an input, and a helper read by nothing', () => {
  const MA = 'k = input.string(kEma, "K", options = [kSma, kEma])\nma(s, n, t) =>\n    switch t\n        kSma => ta.sma(s, n)\n        kEma => ta.ema(s, n)\n'
  same([
    ['a default and options that are names', `kSma = "SMA"\nkEma = "EMA"\n${MA}${out('ma(close, 5, k)')}`, out('ta.ema(close, 5)')],
    ['two of them on one line, for an input with no type', `kSma = "SMA", kEma = "EMA"\nk = input(kEma, "K", options = [kSma, kEma])\nma(s, n, t) =>\n    t == kSma ? sma(s, n) : t == kEma ? ema(s, n) : na\n${out('ma(close, 5, k)')}`,
      out('ema(close, 5)'), '//@version=4\nstudy("t")'],
    ['a name for its text, tested in a helper that keeps what it finds', `kSma = "SMA"\nkEma = "EMA"\nk = input(kEma, "K")\nma(s, n, t) =>\n    r = 0.0\n    if t == kSma\n        r := sma(s, n)\n    if t == kEma\n        r := ema(s, n)\n    r\n${out('ma(close, 5, k)')}`,
      out('ema(close, 5)'), '//@version=4\nstudy("t")'],
    ['a name for a size', `S = size.small\nk = input(S, "K", options = [size.tiny, S])\nf(z) => z == size.small ? 1 : 2\n${out('f(k) * close')}`, out('close'), '//@version=4\nstudy("t")'],
    ['a list handed to a parameter with no type', `f(d) =>\n    ix = d.sort_indices()\n    ix.get(0)\n${out('f(array.from(close, open, high))')}`,
      out('open < close ? 1 : 0')],
    ['a helper that ends in a drawing\'s setter, kept in a name nothing reads', `var line l = line.new(0, 0, 1, 0)\nmove(line x, float p) =>\n    line.set_y1(x, p)\n    line.set_y2(x, p + 1)\nHead = move(l, close)\n${out('line.get_y2(l)')}`,
      out('close + 1')],
  ])
})
