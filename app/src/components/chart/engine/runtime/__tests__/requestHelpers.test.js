/** ENGINE 153 — a script's own helper run on the bars a request asks for, and the timeframe a script works out before the first bar.
 *
 *  Part 1 needs no reading of its own: a helper is its lines written out, so each pair below must be one number on every bar. (That a
 *  request runs its value on the requested bars, kept values included, is `hist-check-575` / `-577`, replayed in `intradayLists.test.js`.)
 *  Part 2 asks only which bars are requested. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

vi.mock('../../lowerTfProven.js', async (orig) => ({ ...(await orig()), lowerTfSeriesUnproven: () => null }))
vi.mock('../../lowerTfServing.js', async (orig) => ({ ...(await orig()), lowerTfCodeUnproven: () => null }))
beforeEach(() => { vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(() => { vi.unstubAllEnvs() })

const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }
let seed = 11
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const ROWS = (() => {
  const out = []
  let p = 100
  for (let d = new Date(Date.UTC(2024, 0, 1, 14, 30)); out.length < 320; d = new Date(+d + 86400000)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const o = p, c = p + (rnd() - 0.5) * 6
    out.push({ t: +d / 1000, o, h: Math.max(o, c) + rnd() * 2, l: Math.min(o, c) - rnd() * 2, c, v: 1000 + Math.round(rnd() * 900) })
    p = c
  }
  return out
})()
const cols = (body, n, v = 6) => {
  const source = `//@version=${v}\nindicator("t")\n${body}`
  const out = computeRuntimeColumns({ id: 'h', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:h', source, outputs: Object.fromEntries(Array.from({ length: n }, (_, k) => [`p${k}`, k])) } },
    ROWS, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, secondary: new Map(), exchangeOf: () => null })
  return Array.from({ length: n }, (_, k) => Array.from(out[`p${k}`]))
}
const W = (expr) => `request.security(syminfo.tickerid, "W", ${expr})`
/** Two ways to write one value: equal on every bar, and a value on most of them. */
const same = (before, a, b, v) => {
  const [x, y] = cols(`${before}\nplot(${W(a)})\nplot(${W(b)})`, 2, v)
  const off = x.map((n, i) => [i, n, y[i]]).filter(([, n, m]) => (Number.isNaN(n) ? !Number.isNaN(m) : !(Math.abs(n - m) < 1e-9)))
  expect(off.slice(0, 3)).toEqual([])
  expect(new Set(x.filter((n) => !Number.isNaN(n)).map((n) => n.toFixed(6))).size).toBeGreaterThan(8)
}

describe('1. a helper on the requested bars is its lines written out', () => {
  it('`ta.change` of a price, of a sum and of a line of its own, beside a kept value', () => {
    const f = (x) => `f() =>\n    s = close - open\n    d = ta.change(${x})\n    var float t = 0.0\n    t += nz(d)\n    t`
    same(`${f('close')}\ng() =>\n    var float t = 0.0\n    t += nz(close - close[1])\n    t`, 'f()', 'g()')
    same(`${f('high + low')}\ng() =>\n    var float t = 0.0\n    t += nz(high + low - high[1] - low[1])\n    t`, 'f()', 'g()')
    same(`${f('s')}\ng() =>\n    var float t = 0.0\n    t += nz((close - open) - (close[1] - open[1]))\n    t`, 'f()', 'g()')
  })
  it('a last line that is an `if`, an `else if` chain or a `switch`', () => {
    same('f() =>\n    if close > open\n        high\n    else\n        low', 'f()', 'close > open ? high : low')
    same('f() =>\n    m = hl2\n    if close > open\n        high\n    else if close < close[1]\n        low\n    else\n        m', 'f()', 'close > open ? high : close < close[1] ? low : hl2')
    same('k = input.string("b")\nf(w) =>\n    m = ta.sma(close, 3)\n    switch w\n        "a" => high\n        => m', 'f(k)', 'ta.sma(close, 3)')
    same('f() =>\n    if close > open\n        high', 'f()', 'close > open ? high : na')
  })
  it('…of several values', () => {
    const [a, b, c, d] = cols(`f(n) =>\n    if n <= 1\n        [float(na), float(na)]\n    else\n        s = 0.0\n        for i = 0 to n - 1\n            s += close[i]\n        [s, s / n]\n[x, y] = ${W('f(5)')}\nplot(x)\nplot(y)\nplot(${W('math.sum(close, 5)')})\nplot(${W('ta.sma(close, 5)')})`, 4, 5)
    for (let i = 60; i < a.length; i += 1) { expect(a[i]).toBeCloseTo(c[i], 8); expect(b[i]).toBeCloseTo(d[i], 8) }
  })
  it('a past at a loop\'s counter or at a count: of a price, of an expression, of a line of its own', () => {
    const f = (x, line = '') => `f(src, n) =>\n${line}    s = 0.0\n    for i = 0 to n - 1\n        s += ${x}[i] * (n - i)\n    s`
    const g = (x) => `${x} * 3 + ${x}[1] * 2 + ${x}[2]`
    same(f('src'), 'f(close, 3)', g('close'))
    same(f('src'), 'f(hlc3, 3)', g('hlc3'))
    same(f('e', '    e = ta.ema(src, 4)\n'), 'f(close, 3)', g('ta.ema(close, 4)'))
    same('f() =>\n    int c = 0\n    c := close > open ? nz(c[1]) + 1 : 0\n    c > 3 ? na : high[c]\ng() =>\n    int c = 0\n    c := close > open ? nz(c[1]) + 1 : 0\n    c == 0 ? high : c == 1 ? high[1] : c == 2 ? high[2] : c == 3 ? high[3] : na', 'f()', 'g()')
  })
  // ⚰️ live before engine 153: the value was kept inside the block, so the weeks the block did not run read missing (75 of 205)
  const block = (sig, line, past, head = 'if close > open') => `${sig} =>\n${line}    float x = na\n    ${head}\n        x := ${past}\n    x`
  it('a NAME\'s past read inside a block is the bar before\'s, whether or not the block ran there', () => {
    const E = '    e = ta.ema(close, 3)\n'
    const T = '    var float t = 0.0\n    t += close\n'
    for (const [before, call, is] of [
      [block('f()', '', 'hlc3[1]'), 'f()', 'hlc3[1]'],
      [block('f()', '    e = high + low\n', 'e[1]'), 'f()', 'high[1] + low[1]'],
      [block('f(s)', '', 's[1]'), 'f(high + low)', 'high[1] + low[1]'],
      [block('f()', E, 'e[1]'), 'f()', 'ta.ema(close, 3)[1]'],
      [block('f()', E, 'e'), 'f()', 'ta.ema(close, 3)'],
      [`g = high + low\n${block('f()', '', 'g[1]')}`, 'f()', 'high[1] + low[1]'],
      [block('f()', `${T}    e = t * 2\n`, 'e[1]'), 'f()', 'ta.cum(close)[1] * 2'],
      [block('f()', T, 't[1]'), 'f()', 'ta.cum(close)[1]'],
    // (the value beside the test, not in its arm: an average written in an arm steps when the arm runs)
    ]) same(before, call, `(close > open ? 0 : na) + ${is}`)
    same(block('f()', E, 'e[1]', 'for i = 0 to 2'), 'f()', 'ta.ema(close, 3)[1]')
    same(block('f()', E, 'e[i]', 'for i = 0 to 2'), 'f()', 'ta.ema(close, 3)[2]')
  })
  it('…while an expression written there, and a function called there, have what the block last left, counted in bars', () => {
    const runs = (x, k = 1) => `ta.valuewhen(close > open, ${x}, 0)[${k}] + (close > open ? 0 : na)`
    same(block('f()', '', '(high + low)[1]'), 'f()', runs('high + low'))
    same(`g(s) => s[1]\n${block('f()', '', 'g(high)')}`, 'f()', runs('high'))
    same(`g(s) =>\n    z = s * 2\n    z[1]\n${block('f()', '', 'g(high)')}`, 'f()', runs('high * 2'))
    same(block('f()', '', '(high + low)[2]'), 'f()', runs('high + low', 2))
  })
  it('…and in a loop what the bar before left, on every pass (`hist-check-257` a1)', () => {
    same(block('f()', '', '(high + low)[1]', 'for i = 0 to 2'), 'f()', 'high[1] + low[1]')
    // (an average written there would step on every pass: it is refused by name)
    expect(() => cols(`f() =>\n    s = 0.0\n    for i = 0 to 2\n        s += ta.ema(close, 3)[1]\n    s\nplot(${W('f()')})`, 1)).toThrow(/conditional-history|does not run on every bar/)
    same('f() =>\n    s = 0.0\n    for i = 0 to 2\n        s += (high + low)[i] * (i + 1)\n    s', 'f()', 'high + low + (high[1] + low[1]) * 2 + (high[2] + low[2]) * 3')
  })
  it('an argument is the caller\'s name, whatever the function calls its own', () => {
    const smma = 'smma(src, length) =>\n    q = 0.0\n    q := na(q[1]) ? src : (q[1] * (length - 1) + src) / length\n    q\n'
    const ma = `${smma}ma(source, length, type) =>\n    switch type\n        "SMA" => ta.sma(source, length)\n        "SMMA" => smma(source, length)\n`
    same(`${ma}ty = input.string("SMMA")`, 'ma(hl2, 5, ty)', 'smma(hl2, 5)')
    same(`${ma}ty = input.string("SMA")`, 'ma(hl2, 5, ty)', 'ta.sma(hl2, 5)')
    same(`${ma}length = 9\nao = ma(hl2, 5, "SMMA") - ma(hl2, length, "SMMA")`, 'ao', 'smma(hl2, 5) - smma(hl2, 9)')
    // the function's own `q`, `i` and `src` are not the caller's
    same('g(x) =>\n    q = 100.0\n    s = 0.0\n    for i = 0 to 1\n        s += x\n    s + q\nf() =>\n    q = close - open\n    s = high\n    g(q + s)', 'f()', '(close - open + high) * 2 + 100')
    same('g(src) => src * 2\nf(src) => g(src + 1)', 'f(close)', '(close + 1) * 2')
    same('g(x) =>\n    s = 0.0\n    for i = 0 to 1\n        s += x\n    s\nf() =>\n    t = 0.0\n    for i = 0 to 2\n        t += g(i * high)\n    t', 'f()', 'high * 6')
  })
  it('CONTROL: none of it is the chart\'s own bars', () => {
    const [w, d] = cols(`f(n) =>\n    s = 0.0\n    for i = 0 to n - 1\n        s += close[i]\n    s\nplot(${W('f(5)')})\nplot(f(5))`, 2)
    expect(w.filter((x, i) => Math.abs(x - d[i]) < 1e-9).length).toBeLessThan(5)
  })
})

describe('2. a timeframe worked out before the first bar', () => {
  const asked = (before, tf, more = {}) => {
    const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${before}\nl = request.security_lower_tf(syminfo.tickerid, ${tf}, close)\nplot(l.size())`,
      { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: SYMBOL, ...more })
    return b.ok ? b.ir.requests.map((r) => r.target.code).join() : b.refusal.guard
  }
  const TEXT = 'txt(simple int s, simple float m = 1.0) =>\n    float q = s / 60 * math.max(m, 1)\n    string r = switch\n        q < 1440 => str.tostring(math.round(q))\n        => "D"\n'
  it('through helpers handed helpers, defaults and names', () => {
    expect(asked(`${TEXT}least(simple int s) =>\n    int r = s < 5 ? 1 : s`, 'txt(least(int(timeframe.in_seconds() / int(48 * 1.0))))')).toBe('30')
    expect(asked(TEXT, 'txt(1800)')).toBe('30')
    expect(asked(TEXT, 'txt(m = 2, s = 1800)')).toBe('60')
    expect(asked(TEXT, 'txt(1800, 2, 3)')).toBe('runtime:request')
    // (one line, its arguments named and turned round; a helper inside `str.tostring`)
    expect(asked('f(simple int s, simple float m) => str.tostring(math.round(s / m))\nvar string tf = f(m = 60, s = 1800)', 'tf')).toBe('30')
    expect(asked('least(simple int s) =>\n    int r = math.max(s, 5)\n    r', 'str.tostring(least(30))')).toBe('30')
  })
  it('kept in a `var` that every bar writes alike, or the first bar alone does', () => {
    const chain = 'var tf = ""\nif timeframe.isintraday\n    q = timeframe.in_seconds() / 60\n    tf := q <= 5 ? "1" : "5"\nelse if timeframe.isdaily\n    tf := "60"\nelse\n    tf := "30"'
    expect(asked(chain, 'tf')).toBe('60')
    expect(asked('var string tf = "5"\nif barstate.isfirst\n    int cs = timeframe.in_seconds()\n    tf := cs >= 14400 ? "60" : "15"', 'tf')).toBe('60')
  })
  // (engine 155: v6 lets the text change from bar to bar, `hist-check-640`: every period it can be is read, and the bar picks)
  it('one that is another text on a later bar asks for every text it can be', () => {
    expect(asked('var string tf = "5"\nif barstate.isfirst\n    tf := "60"\nelse\n    tf := "30"', 'tf')).toBe('30,60,5')
    expect(asked('var string tf = "5"\ntf := tf == "5" ? "60" : "5"', 'tf')).toBe('60,5')
    expect(asked('var string a = "15"\nb = a\na := "60"', 'b')).toBe('60,15')
  })
  it('a name read before a line of a later bar changes it', () => {
    expect(asked('var string a = "15"\nstring b = ""\nif close > open\n    b := a\nelse\n    b := a\na := "60"', 'b')).toBe('60,15,')
  })
  it('under a name of its own beside `timeframe.isseconds`, and with one side of `and` / `or` decided', () => {
    expect(asked('int f = timeframe.in_seconds() / 60\nstring timeframe = str.tostring(math.round(f / 10))\ntimeframe := timeframe.isseconds and f <= 0.2 ? "1S" : timeframe', 'timeframe')).toBe('144')
    const pick = 'pick(bool on) =>\n    tf = "60"\n    if on and timeframe.isweekly\n        tf := "240"\n    if on or timeframe.isdaily\n        tf := "30"\n    tf'
    expect(asked(pick, 'pick(close > open)')).toBe('30')
    expect(asked('pick(bool on) =>\n    tf = "60"\n    if on and timeframe.isdaily\n        tf := "240"\n    tf', 'pick(close > open)')).toBe('240,60')
  })
  it('by what the symbol is: a share before a chart is chosen, the chart\'s own after', () => {
    const by = 'bool round = syminfo.type == "crypto" or syminfo.type == "forex"\nf() => round ? "120" : "30"'
    expect(asked(by, 'f()')).toBe('30')
    expect(asked(by, 'f()', { symbol: undefined, symbolAtBind: true })).toBe('30')
    expect(asked('f() => syminfo.type == "fund" ? "120" : "30"', 'f()', { symbol: { ticker: 'SPY', exchange: 'AMEX', securityType: 'ETF' } })).toBe('120')
  })
})

describe('2b. a session a helper writes', () => {
  const HELPERS = (start) => `int start = 9 * 60 + int(str.tonumber(${start}))
HHMM(int m) =>
    int w = m % 1440
    int h = int(math.floor(w / 60))
    int k = w % 60
    (h < 10 ? "0" : "") + str.tostring(h) + (k < 10 ? "0" : "") + str.tostring(k)
ses(int p) => HHMM(start) + "-" + HHMM(start + p)
f(string s) =>
    bool i = not na(time(timeframe.period, s, "America/New_York"))
    var float r = na
    if i
        r := close
    r`
  const windows = (start, value) => {
    const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${HELPERS(start)}\nplot(request.security(syminfo.tickerid, "15", ${value}))`,
      { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: SYMBOL })
    // (a window is held as the clock minutes it opens and closes at)
    return b.ok ? [...new Set([...JSON.stringify(b.ir).matchAll(/"field":"minute"\}\},"right":\{"kind":"num","value":(\d+)/g)].map((m) => Number(m[1])))] : b.refusal.guard
  }
  it('is the text it writes: two clock times put together from a setting, `0` minutes included', () => {
    expect(windows('input.string("30")', 'f("0930-0935")')).toEqual([570, 575])
    expect(windows('input.string("30")', 'f(ses(5))')).toEqual([570, 575])
    expect(windows('input.string("30")', 'f(ses(30))')).toEqual([570, 600])
    expect(windows('input.string("30")', 'na(time(timeframe.period, ses(60), "America/New_York")) ? 0 : 1')).toEqual([570, 630])
  })
  it('CONTROL: one that a bar decides, and a setting that spells no plain number, are refused', () => {
    expect(windows('input.string("30")', 'f(ses(close > open ? 5 : 10))')).toBe('runtime:history-dynamic-offset')
    expect(windows('input.string("x30")', 'f(ses(5))')).toBe('runtime:history-dynamic-offset')
  })
})

describe('2c. what a request hands back that is no number', () => {
  const eq = (body, n = 1) => {
    const got = cols(body, n + 1)
    for (let k = 1; k <= n; k += 1) expect(got[k].filter((x, i) => i > 30 && x !== got[0][i])).toEqual([])
    expect(new Set(got[0]).size).toBeGreaterThan(1)
  }
  it('a text, alone, beside a number, out of a helper, and joined where it is asked for', () => {
    const up = W('close > open ? 1 : 0')
    eq(`plot(${up})\ns = ${W('close > open ? "up" : "down"')}\nplot(s == "up" ? 1 : 0)`)
    eq(`plot(${up})\n[c, s] = ${W('[close, close > open ? "up" : "down"]')}\nplot(s == "up" ? 1 : 0)`)
    eq(`plot(${up})\nf() =>\n    string s = "down"\n    if close > open\n        s := "up"\n    [s, close]\n[s, c] = ${W('f()')}\nplot(s == "up" ? 1 : 0)`)
    eq(`plot(${up})\nplot(str.length("x" + ${W('close > open ? "up" : "down"')}) == 3 ? 1 : 0)`)
  })
  it('a list the run changes is the requested bar\'s until the next one, and never another request\'s', () => {
    const [n, week, other] = cols(`h = ${W('array.from(close)')}\nif not na(h)\n    h.push(1)\nplot(na(h) ? na : h.size())\nplot(${W('bar_index')})\ng = ${W('array.from(close)')}\nplot(na(g) ? na : g.size())`, 3)
    for (let i = 20; i < n.length; i += 1) expect([n[i], other[i]]).toEqual([week[i] === week[i - 1] ? n[i - 1] + 1 : 2, 1])
  })
  it('a map and a record, and a number the run settles before its first bar read inside the function', () => {
    const up = W('close > open ? close : open')
    eq(`plot(${up})\ntype cell\n    float p\nc = ${W('cell.new(math.max(close, open))')}\nplot(na(c) ? na : c.p)`)
    eq(`plot(${up})\nk() =>\n    var map<string, float> m = map.new<string, float>()\n    m.put("x", math.max(close, open))\n    m\nz = ${W('k()')}\nplot(na(z) ? na : z.get("x"))`)
    eq(`plot(${W('close > open ? 2 : 0')})\np = input.string("Two")\nvar int mult = switch p\n    "Two" => 2\n    => 1\nf(simple bool d) =>\n    if d\n        float x = close > open ? mult : 0\n        request.security(syminfo.tickerid, "W", x)\n    else\n        close\nplot(f(true))`)
  })
  it('a list of the script the function only asks', () => {
    const src = (ask) => `plot(${W('close > open ? 1 : 0')})\nvar ups = array.from(1, 3)\nf() =>\n    var array<int> n = array.new<int>()\n    n.push(1)\n    ${ask} and close > open ? 1 : 0\nplot(${W('f()')})`
    eq(src('ups.includes(3)'))
    expect(() => cols(src('ups.pop() == 3'), 2)).toThrow(/changes `ups`/)
  })
  it('a row put into a matrix by name goes after the last', () => {
    const [n, first, last] = cols('var m = matrix.new<float>()\nm.add_row(array_id = array.from(close))\nplot(m.rows())\nplot(m.get(0, 0))\nplot(m.get(m.rows() - 1, 0))', 3)
    expect([n[50], first[50], last[50]]).toEqual([51, ROWS[0].c, ROWS[50].c])
  })
  it('pivot levels in a block a fixed parameter picks, asked for or on the chart', () => {
    const src = (d) => `f(simple bool d) =>\n    if d\n        ta.pivot_point_levels("Traditional", timeframe.change("W"))\n    else\n        array.from(close)\na = f(${d})\nplot(a.get(0))\nb = ta.pivot_point_levels("Traditional", timeframe.change("W"))\nplot(b.get(0))`
    const [x, y] = cols(src('true'), 2)
    expect(x.slice(20)).toEqual(y.slice(20))
    expect(() => cols(src('close > open').replace('simple bool', 'bool'), 2)).toThrow(/pivot_point_levels/)
  })
  it('CONTROL: a script with no request — the past of a list a `var` holds is that bar\'s', () => {
    const [now, was] = cols('var array<float> a = array.new<float>()\na.push(close)\nb = a[1]\nplot(a.size())\nplot(na(b) ? na : b.size())', 2)
    expect([now[40], was[40], was[0]]).toEqual([41, 40, NaN])
  })
})

describe('3. readings (NYSE:RDDT 1D, from the listing)', () => {
  const read = (id, v, left = null) => {   // `left`: a column whose request this engine refuses, `[title, its call]`
    const d = JSON.parse(readFileSync(resolve(__dirname, `../../../../../../../tests/fixtures/vendor/harness/${id}.json`), 'utf8'))
    const rows = d.bars.rows.map(([t, o, h, l, c, vol]) => ({ t, o, h, l, c, v: vol }))
    const names = [...d.source.text.matchAll(/^plot\(.*"([^"]+)"\)$/gm)].map((m) => m[1])
    expect(d.source.text).toContain(`//@version=${v}`)
    const out = computeRuntimeColumns({ id: 'r', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:r', source: left ? d.source.text.replace(left[1], '0') : d.source.text, outputs: Object.fromEntries(names.map((_, k) => [`p${k}`, k])) } },
      rows, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, secondary: new Map(), exchangeOf: () => null })
    const wrong = []
    names.forEach((title, k) => {
      if (left && title === left[0]) return
      const col = d.study.plots.findIndex((p) => p.title === title) + 1
      expect(col, title).toBeGreaterThan(0)
      d.plotValues.rows.forEach((row, i) => {
        const [ours, theirs] = [out[`p${k}`][i], row[col]]
        if (theirs === null ? !Number.isNaN(ours) : !(Math.abs(ours - theirs) <= 1e-9 * Math.max(1, Math.abs(theirs)))) wrong.push([title, i, theirs, ours])
      })
    })
    expect(wrong.slice(0, 4)).toEqual([])
    return names.length
  }
  it('hist-check-565: an anchor whose period a helper picks by a setting, and `timestamp` with its parts by name in any order', () => {
    expect(read('hist-check-565-rddt-1d-2026-12-24', 5)).toBe(8)
  })
  it('hist-check-564, -578: a list, a matrix, a map, a record: one for each requested bar, changed until the next one', () => {
    expect(read('hist-check-564-rddt-1d-2026-12-24', 6)).toBeGreaterThan(5)
    expect(read('hist-check-578-rddt-1d-2026-12-24', 6)).toBe(17)
  })
  it('hist-check-580, -581: a list kept in a `var`, and one whose past is read', () => {
    expect(read('hist-check-580-rddt-1d-2026-12-24', 6)).toBe(16)
    expect(read('hist-check-581-rddt-1d-2026-12-24', 6)).toBe(20)
  })
  it('hist-check-579: pivot levels out of a requested month, and a share\'s settlement', () => {
    expect(read('hist-check-579-rddt-1d-2026-12-24', 6)).toBe(16)
  })
  it('hist-check-582: the week, month, quarter and year ahead of a bar or behind it', () => {
    expect(read('hist-check-582-rddt-1d-2026-12-24', 6, ['A33', 'time("2W", timeframe_bars_back = -1)'])).toBe(34)
  })
  it('hist-check-566: `vwap(x)` of a value the script works out, in v3', () => {
    expect(read('hist-check-566-rddt-1d-2026-12-24', 3)).toBe(4)
  })
})

describe("engine 155 — a function called by a requested one keeps its own names, and more of the language runs there", () => {
  const TWICE = (q) => `ins(float s) =>
    ${q} = s * 2
    b = s * 3
    ${q} + b
f${q}() =>
    a = close * 100
    b = ins${q === 'a' ? '' : '2'}(open)
    var float n = 0
    n += b
    n + a`
  it('a name both functions use is each one\'s own', () => {
    same(`${TWICE('a')}\n${TWICE('q').replace('ins(', 'ins2(')}`, 'fa()', 'fq()')
  })
  it('… and where one calls a text by it, the other a yes/no', () => {
    const F = (q, k) => `ins${k}(float s) =>
    ${q} = s > 100
    b = s > 90
    ${q} or b
f${k}(string m) =>
    a = m == "x" ? "u" : "v"
    b = ins${k}(open)
    var int n = 0
    n += b ? 1 : 0
    a == "u" ? n : 0`
    same(`${F('a', 1)}\n${F('q', 2)}`, 'f1("x")', 'f2("x")')
  })
  it('… and where the function called hands back a line that has the caller\'s name for a text', () => {
    const F = (q, k) => `pick(string own, string mode) =>
    mode == "Local" ? own : mode
ins${k}(string sess, string tz) =>
    ${q} = not na(time(timeframe.period, sess, tz))
    ${q}
f${k}(string mode) =>
    a = pick("America/New_York", mode)
    b = ins${k}("0930-1200", a)
    var int n = 0
    n += b ? 1 : 2
    n`
    for (const [q, k] of [['a', 1], ['q', 2]]) {
      const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${F(q, k)}\nplot(request.security(syminfo.tickerid, "60", f${k}("Local")))`,
        { bars: [], inputs: {}, pane: true, basePeriod: 'D', symbol: SYMBOL, objectsInRun: true, historyFromListing: true })
      expect(b.ok, `${q}: ${b.refusal && b.refusal.message}`).toBe(true)
    }
  })
  const KEPT = (line) => `
    var float r = na
    r := na(r[1]) ? s : r[1] + 0.1 * (s - r[1])
    r + ${line}`
  // (each pair: the same helpers, with the names they share and with names that differ)
  const PAIR = (body, names) => {
    const other = names.reduce((t, [n, m]) => t.replace(new RegExp(`@${n}\\b`, 'g'), m), body)
    return [names.reduce((t, [n]) => t.replace(new RegExp(`@${n}\\b`, 'g'), n), body), other]
  }
  const both = (body, names, call = 'f()') => {
    const [shared, apart] = PAIR(body, names)
    const at = (text) => cols(`${text}\nplot(${W(call)})`, 1)[0]
    const x = at(shared), y = at(apart)
    expect(x.map((n, i) => [i, n, y[i]]).filter(([, n, m]) => (Number.isNaN(n) ? !Number.isNaN(m) : !(Math.abs(n - m) < 1e-9))).slice(0, 3)).toEqual([])
    expect(new Set(x.filter((n) => !Number.isNaN(n)).map((n) => n.toFixed(6))).size).toBeGreaterThan(8)
  }
  it('a parameter, a line and a kept value of a called function under names of the caller\'s', () => {
    both('g(float @s) =>\n    @a = @s * 2\n    @a + 1\nf() =>\n    s = close\n    a = g(open)\n    var float n = 0\n    n += a\n    n + s', [['s', 'q'], ['a', 'r']])
    both('g(float @s) =>\n    var float @n = 0\n    @n += @s\n    @n\nf() =>\n    s = close\n    var float n = 0\n    n += g(open)\n    n + s', [['s', 'q'], ['n', 'r']])
  })
  it('… through a function between them, and of a name of the script\'s own', () => {
    both('g(float u) =>\n    @x = u * 2\n    y = @x + 1\n    @x + y\nh(float p) => g(p)\nf() =>\n    x = close\n    var float n = 0\n    n += h(x)\n    n + x', [['x', 'q']])
    both('y = close * 2\nz = y + 1\ng(float u) =>\n    @y = u\n    var float n = 0\n    n += @y\n    n + z', [['y', 'q']], 'g(open)')
    both('y = close * 2\nz = y + 1\ng(float u) =>\n    @y = u\n    @y * 3 + z\nf() =>\n    var float n = 0\n    n += g(open)\n    n', [['y', 'q']])
    both('y = close * 2\ng(float u) =>\n    @y = y + u\n    @y * 3\nf() =>\n    var float n = 0\n    n += g(open)\n    n', [['y', 'q']].map(([a, b]) => [a, b]))
    both('g(float @u) => @u * 2 + close\nh(float u) => g(u + 1)\nf() =>\n    u = open\n    var float n = 0\n    n += h(u * 3)\n    n + u', [['u', 'q']])
  })
  it('`ta.change(x, n)`, `ta.mom` and `ta.roc` of what a function is handed, beside a value it keeps', () => {
    same(`k(s, n) =>${KEPT('ta.change(s, n)')}\nm(s, n) =>${KEPT('(s - s[4])')}`, 'k(close, 4)', 'm(close, 4)')
    same(`k(s, n) =>${KEPT('ta.mom(s, n)')}\nm(s, n) =>${KEPT('(s - s[4])')}`, 'k(close, 4)', 'm(close, 4)')
    same(`k(s, n) =>${KEPT('ta.roc(s, n)')}\nm(s, n) =>${KEPT('100 * (s - s[4]) / s[4]')}`, 'k(close, 4)', 'm(close, 4)')
  })
  it('… and `ta.mom` of a value that moves inside the function', () => {
    same('k() =>\n    var float r = 0.0\n    r := r * 0.5 + close\n    ta.mom(r, 3)\nm() =>\n    var float r = 0.0\n    r := r * 0.5 + close\n    r - r[3]', 'k()', 'm()')
  })
  it('`f(f(x))` is no function that calls itself, one line after another or in one', () => {
    const F = (n) => `${n}(float x, int n) =>
    var float e = na
    if na(e)
        e := x
    e := (x - e) * (2.0 / (n + 1)) + e
    e`
    const twice = `${F('f')}\n${F('g')}\nk() =>\n    a = f(math.abs(close - close[1]), 3)\n    b = f(a, 5)\n    b\nm() =>\n    a = f(math.abs(close - close[1]), 3)\n    b = g(a, 5)\n    b\no() => f(f(math.abs(close - close[1]), 3), 5)`
    same(twice, 'k()', 'm()')
    same(twice, 'o()', 'm()')
    same(`${twice}\nh(x) => f(x, 3) + 1\np() =>\n    a = h(close)\n    f(a, 5)\nr() =>\n    a = h(close)\n    g(a, 5)`, 'p()', 'r()')
  })
  it('CONTROL: a function that does call itself is refused by that name', () => {
    const b = buildRuntimeIr('//@version=6\nindicator("t")\nf(x) =>\n    var float e = 0\n    e := e + f(x)\n    e\nplot(request.security(syminfo.tickerid, "W", f(close)))', { bars: [], inputs: {}, pane: true, basePeriod: 'D', symbol: SYMBOL, objectsInRun: true })
    expect(b.ok).toBe(false)
    expect(b.refusal.message).toMatch(/calls itself/)
  })
  it('a day of the week by its name', () => {
    const f = (n, friday) => `${n}(float c) =>\n    var int n = 0\n    n += c > open ? ${friday} : 1\n    n`
    same(`${f('k', 'dayofweek.friday')}\n${f('m', '6')}`, 'k(close)', 'm(close)')
  })
  it('a function of one line that names its value, and a column that is one number', () => {
    same('k(c) => x = c * 2 + 1\nm(c) => c * 2 + 1', 'k(close)', 'm(close)')
    same('k(c) =>\n    x = float(na)\n    var float s = 0.0\n    s += c\n    na(x) ? s : 0\nm(c) =>\n    var float s = 0.0\n    s += c\n    s', 'k(close)', 'm(close)')
  })
  it('a past whose distance a function of the script answers', () => {
    same('since(bool c) =>\n    var int n = 0\n    n := c ? 0 : n + 1\n    math.min(n, 5)\nk() =>\n    j = since(close > open)\n    high[j]\nm() =>\n    var int n = 0\n    n := close > open ? 0 : n + 1\n    j = math.min(n, 5)\n    high[j]', 'k()', 'm()')
  })
})

describe('engine 155 — `timeframe.*` in a request is the requested one\'s, never the chart\'s', () => {
  const built = (body, tf) => buildRuntimeIr(`//@version=6\nindicator("t")\n${body}`, { bars: [], inputs: {}, pane: true, plotColours: true, tf, basePeriod: tf, symbol: SYMBOL, objectsInRun: true, historyFromListing: true })
  const FACTS = ['timeframe.multiplier', 'timeframe.isintraday ? 1 : 0', 'str.length(timeframe.period)', 'timeframe.in_seconds()']
  // (an hourly chart does not read three days: what the script asks of that period has no answer there. ⚰️ The chart's own "60" was handed to it)
  it.each(FACTS)('three days asked of an hourly chart: `%s` is refused by name, alone and in a function', (fact) => {
    for (const body of [`plot(request.security(syminfo.tickerid, "3D", ${fact}))`, `f() => ${fact}\nplot(request.security(syminfo.tickerid, "3D", f()))`,
      `f() =>\n    var int k = 0\n    k := k + 1\n    k + (${fact})\nplot(request.security(syminfo.tickerid, "3D", f()))`]) {
      const b = built(body, '60')
      expect(b.ok, body).toBe(false)
    }
  })
  it('… and so is what is not held of another symbol, in a function of one line', () => {
    const b = built('f() => str.length(syminfo.description)\nplot(request.security("NASDAQ:AAPL", "W", f()))', 'D')
    expect(b.ok).toBe(false)
  })
  it('CONTROL: on a daily chart, where three days are read, each is served', () => {
    for (const fact of FACTS) { const b = built(`f() => ${fact}\nplot(request.security(syminfo.tickerid, "3D", f()))`, 'D'); expect(b.ok, `${fact}: ${b.refusal && b.refusal.message}`).toBe(true) }
  })
  it('weeks of Heikin-Ashi bars: the period is the week', () => {
    const b = built('plot(request.security(ticker.heikinashi(syminfo.tickerid), "W", str.length(timeframe.period) + timeframe.multiplier))', 'D')
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
    expect(JSON.stringify(b.ir.requests[0].value)).toContain('"1W"')
  })
})
