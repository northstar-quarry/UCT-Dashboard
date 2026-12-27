// app/src/components/chart/engine/runtime/__tests__/lengthsBeforeBars.test.js
//
// ─── ⭐⭐ ENGINE 159: A LENGTH THE SCRIPT WORKS OUT BEFORE ITS FIRST BAR ───────────────────────────────────────────────────────────────
//
// `hist-check-885` (NYSE:RDDT 1D, every bar from the listing): a length stepped inside a function, read off a list, chosen by the symbol,
// by a table of tables or by the timeframe a request asks for. `-886`: a length of -1 or 0 in an arm not taken raises nothing, for eight
// functions. `-887` to `-891`: taken, TradingView stops the script on bar 0 (RE10001: rising, highest, ema and sma with -1, rising with 0).
// Below them: each spelling equals the plain one, and a length that does change from bar to bar is still refused by name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(openDoor)
afterEach(closeDoor)

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(readFileSync(resolve(DIR, `hist-check-${n}-rddt-1d-2026-12-26.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const BARS = barsOf(load(886))
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))

// (a plot of nothing asked about: with it the script is run bar by bar, whichever of the two ways it would have taken)
const BY_BAR = 'zzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'

describe.each([[885, 'as pasted', ''], [885, 'bar by bar', BY_BAR], [886, 'as pasted', ''], [886, 'bar by bar', BY_BAR]])('hist-check-%i %s', (n, _way, more) => {
  it('every plot on every bar', () => {
    const cap = load(n)
    const bars = barsOf(cap)
    const r = paste(`${cap.source.text}\n${more}`, { bars, symbol: RDDT })
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const at = new Map(cap.plotValues.rows.map((row) => [row[0], row]))
    expect(r.plots.length).toBe(cap.study.plots.length + (more ? 1 : 0))
    r.plots.slice(0, cap.study.plots.length).forEach((col, k) => {
      const wrong = bars.map((b, i) => [i, col[i], (at.get(b.t) || [])[k + 1]])
        .filter(([, g, w]) => w !== undefined && !same(g, w === null ? NaN : w))
      expect(wrong.slice(0, 5), cap.study.plots[k].title).toEqual([])
    })
  })
})

const script = (body, v = 6) => `//@version=${v}\nindicator("a")\n${body}\n`
const run = (body, v) => paste(script(body, v), { bars: BARS, symbol: RDDT })
const equal = (body, plain, v, from = 0) => {
  sameAs(body, plain, v, from)
  sameAs(`${body}\n${BY_BAR}`, plain, v, from)
}
const sameAs = (body, plain, v, from) => {
  const a = run(body, v)
  const b = run(plain, v)
  expect(a.ok, a.reason).toBe(true)
  expect(a.errors).toEqual({})
  expect(b.errors).toEqual({})
  const wrong = Array.from(a.plots[0], (x, i) => [i, x, b.plots[0][i]]).slice(from).filter(([, x, y]) => !same(x, y))
  expect(wrong.slice(0, 5)).toEqual([])
  expect(Array.from(b.plots[0]).filter(Number.isFinite).length).toBeGreaterThan(100)
}
const refused = (body, v) => {
  const r = run(body, v)
  expect(r.ok).toBe(false)
  return `${r.reason} ${r.declined ? JSON.stringify(r.declined) : ''}`
}

describe('a length of -1 or 0 that is taken stops the script on its first bar', () => {
  it.each([['ta.rising(close, m) ? 1 : 0', -1, 'rising'], ['ta.highest(high, m)', -1, 'highest'], ['ta.ema(close, m)', -1, 'ema'],
    ['ta.rising(close, m) ? 1 : 0', 0, 'rising'], ['ta.sma(close, m)', -1, 'sma'], ['ta.falling(close, m) ? 1 : 0', -1, 'falling']])('%s with %i', (call, m, fn) => {
    const r = run(`int m = input.int(${m}, "Length")\nplot(${call}, "A2")`)
    expect(r.ok, r.reason).toBe(true)
    expect(JSON.stringify(r.errors)).toContain(`Invalid value of the 'length' argument (${m}) in the '${fn}' function`)
  })
  it('a half cut to nothing on a line of the function, handed a series, in an arm not taken', () => {
    const f = 'f(float s, int len) =>\n    half = len / 2\n    ta.highest(s, half)\n'
      + 'g(string t, float s, int len) =>\n    float o = 0.0\n    if t == "A"\n        o := f(s, len)\n    else\n        o := ta.sma(s, len)\n    o\n'
    equal(`${f}plot(g(input.string("B", "k", options = ["A", "B"]), ta.sma(close, 3), 1))`, 'plot(ta.sma(close, 3))')
  })
})

describe('a name of a function is its own, never the script\'s of the same spelling', () => {
  it('on the bars a request asks for', () => {
    const body = (outer) => `${outer}f(s) =>\n    n = 2\n    if s > 100\n        n := 3\n    ta.sma(s, n)\n`
    equal(`${body('int n = array.from(1, 2, 3).indexof(2) + 3\n')}plot(request.security(syminfo.tickerid, "W", f(close) + ta.sma(close, n)))`,
      `${body('')}plot(request.security(syminfo.tickerid, "W", f(close) + ta.sma(close, 4)))`)
  })
})

describe('the timeframe a request asks for decides a length in it', () => {
  it.each([
    ['written there', 'plot(request.security(syminfo.tickerid, "W", ta.ema(close, timeframe.isweekly ? 3 : 5)))'],
    ['a name of the script', 'n = timeframe.isweekly ? 3 : 5\nplot(request.security(syminfo.tickerid, "W", ta.ema(close, n)))'],
    ['a function', 'r(int len) => ta.ema(close, timeframe.isweekly ? len : len * 2)\nplot(request.security(syminfo.tickerid, "W", r(3)))'],
    ['by its size', 'r(int len) => ta.ema(close, timeframe.multiplier == 1 and timeframe.isweekly ? len : len * 2)\nplot(request.security(syminfo.tickerid, "W", r(3)))'],
  ])('%s', (_, body) => equal(body, 'plot(request.security(syminfo.tickerid, "W", ta.ema(close, 3)))'))
  it('and the chart\'s own beside it', () => equal('n = timeframe.isweekly ? 3 : 5\nplot(ta.ema(close, n))', 'plot(ta.ema(close, 5))'))
})

const TABLE = (name, off) => `int ${name} = switch key\n${[1, 2, 3, 4, 5, 6].flatMap((a) => [1, 2, 3, 4].map((b) => `    ${a}${b} => ${off + a + b}\n`)).join('')}    => 2\n`
const KEYS = (tf) => 'kind() =>\n    s = syminfo.ticker\n    str.contains(s, "XAU") ? 1 : syminfo.type == "forex" ? 2 : str.contains(s, "RD") ? 3 : 4\n'
  + 'mins() =>\n    float m = 0.0\n    if timeframe.isminutes\n        m := timeframe.multiplier * 1.0\n    else if timeframe.isdwm\n        m := timeframe.multiplier * 1440.0\n    m\n'
  + 'float M = mins()\ncls() =>\n    int c = 3\n    if M <= 1.0\n        c := 1\n    else\n        c := 6\n    c\nK = kind()\nint T = cls()\n'
  + 'string I = input.string("Auto", "x", options = ["Auto", "One", "Two"])\nint A = switch I\n    "One" => 1\n    "Two" => 2\n    => K\n'
  + `string J = input.string("Auto", "y", options = ["Auto", "One", "Two"])\nint B = switch J\n    "One" => 1\n    "Two" => 2\n    => ${tf}\nint key = B * 10 + A\n`
describe('a table read by a key that other tables give', () => {
  it('equals the lengths it settles to', () => equal(`${KEYS('T')}${TABLE('L', 0)}${TABLE('S', -6)}plot(ta.ema(ta.ema(close, L), S))`, 'plot(ta.ema(ta.ema(close, 9), 3))'))
  it('a key that changes from bar to bar is refused by name', () => {
    expect(refused(`${KEYS('close > open ? 1 : 2')}${TABLE('L', 0)}plot(ta.ema(close, L))`)).toContain('`L`')
  })
})

const HANDED = 'dsma(src, int period) =>\n    var float filt = 0.0\n    filt := nz(filt[1]) * 0.5 + src * 0.5\n    ta.ema(filt, period)\n'
describe('a length stepped in a function', () => {
  it('on the function\'s own lines, line by line', () => equal(
    `${HANDED}pt(src, period) =>\n    length = period\n    a = dsma(src, length)\n    length += 3\n    a + dsma(src, length)\nplot(pt(close, input.int(5)))`,
    `${HANDED}plot(dsma(close, 5) + dsma(close, 8))`, 5))
  it.each([
    ['in a block', '    length = period\n    if close > open\n        length += 3\n    dsma(src, length)\n'],
    ['kept between bars', '    var length = period\n    length += 1\n    dsma(src, length)\n'],
    ['in a loop', '    length = period\n    t = 0.0\n    for i = 0 to 2\n        t += dsma(src, length)\n        length += 1\n    t\n'],
  ])('%s is refused', (_, lines) => { refused(`${HANDED}pt(src, period) =>\n${lines}plot(pt(close, input.int(5)))`, 5) })
})

describe('a count handed to a function that asks for other bars too', () => {
  const F = 'f(src, res, back) =>\n    [w, x] = request.security(syminfo.tickerid, res, [close, bar_index])\n    float t = 0.0\n    for i = 0 to back\n        t := t + nz(src[i])\n    t\n'
    + 'secs(r) =>\n    r == "1M" ? 43200 : 0\nmine() =>\n    float m = 0.0\n    if timeframe.isdwm\n        m := timeframe.isdaily ? 1440 : 43200\n    m\n'
    + 'r = input.timeframe("", "r")\nres = mine() > secs(r) ? "" : r\n'
  it('the loop\'s end is the parameter, no name of the loop\'s', () => equal(`${F}plot(f(close, res, 5))`, 'plot(math.sum(nz(close), 6))', 5, 6))
  it('and one worked out from the timeframe chosen', () => equal(`${F}n = res == "" ? 5 : 7 * secs(res) / mine()\nplot(f(close, res, n))`, 'plot(math.sum(nz(close), 6))', 5, 6))
})

describe('a text the script settles, for a session and its zone', () => {
  const at = (s, zone = '"America/New_York"') => `plot(na(time(timeframe.period, ${s}, ${zone})) ? 0 : close)`
  it('hours printed by a helper from a number', () => equal(
    `hh(int m) =>\n    int h = math.floor(m / 60)\n    str.tostring(h, "00") + str.tostring(m % 60, "00")\n${at('hh(570) + "-1600"')}`, at('"0930-1600"')))
  it('a zone a switch gives, whose last arm is the setting itself, read in a function', () => equal(
    `string Z = input.string("NY", "z", options = ["NY", "UTC"])\nstring TZ = switch Z\n    "NY" => "America/New_York"\n    => Z\n`
    + `o(string S) => na(time(timeframe.period, S, TZ)) ? 0 : close\nplot(o("0930-1600"))`, at('"0930-1600"')))
  const ON = 'o(string S) =>\n    not na(time(timeframe.period, S, "America/New_York")) ? 1 : 0\n'
  const asked = (lines, s) => `${lines}plot(request.security(syminfo.tickerid, "W", o(${s})) * close)`
  it('in a function a request runs: printed there from the function\'s own number', () => equal(
    asked('int H = input.int(9)\no(int h) =>\n    string S = str.tostring(h, "00") + "30-1600"\n    not na(time(timeframe.period, S, "America/New_York")) ? 1 : 0\n', 'H'),
    asked(ON, '"0930-1600"')))
  it('and handed to it in a name, from the place of a choice in a list', () => equal(
    asked(`string W = input.string("9 AM", "w", options = ["8 AM", "9 AM", "10 AM"])\nvar O = array.from("8 AM", "9 AM", "10 AM")\nint n = O.indexof(W) * 60 + 510\n`
      + `hh(int m) => str.tostring(math.floor(m / 60), "00") + str.tostring(m % 60, "00")\nstring S = hh(n) + "-1600"\n${ON}`, 'S'),
    asked(ON, '"0930-1600"')))
  it('a zone that changes from bar to bar is each bar\'s own', () => equal(
    `o(string S) =>\n    string TZ = close > open ? "America/New_York" : "UTC"\n    na(time(timeframe.period, S, TZ)) ? 0 : close\nplot(o("0930-1000"))`,
    'plot(na(close > open ? time(timeframe.period, "0930-1000", "America/New_York") : time(timeframe.period, "0930-1000", "UTC")) ? 0 : close)'))
})

describe('⛔ a local read through the locals above it', () => {
  // each line names the one before it twice, so written out in full it doubles at every one
  it('is a value worked out on the bar past a size, not a sum written out for ever', () => {
    const lines = Array.from({ length: 25 }, (_, k) => `    x${k + 1} = x${k} + x${k} - x${k}\n`).join('')
    const r = paste(`//@version=5\nindicator("a")\nf(src, len) =>\n    x0 = len\n${lines}    s = 0.0\n    for i = 0 to x25\n        s += src[i]\n    s\nplot(f(close, 5))\n`, { bars: walk(7, 60) })
    expect(r.ok, r.reason).toBe(true)
    expect(Array.from(r.plots[0]).slice(5)).toEqual(Array.from(paste('//@version=5\nindicator("a")\ns = 0.0\nfor i = 0 to 5\n    s += close[i]\nplot(s)\n', { bars: walk(7, 60) }).plots[0]).slice(5))
  })
  it.each([
    ['an average', 'ta.sma(src, m)', 'ta.sma(close, 3)'],
    ['a bar back', 'src[m]', 'close[3]'],
  ])('is what its line gave it, not what a later line gives the name it read: %s', (_, body, plain) => {
    // (`n` turns on a bar where `m` reads it, so nothing before the first bar says what it is there)
    const r = paste(`//@version=5\nindicator("a")\nf(src, len) =>\n    n = len\n    n := nz(src[1]) > 0 ? 3 : 4\n    m = n * 1\n    n := len + 5\n    ${body}\nplot(f(close, 2))\n`, { bars: walk(7, 60) })
    const want = paste(`//@version=5\nindicator("a")\nplot(${plain})\n`, { bars: walk(7, 60) })
    expect(r.ok, r.reason).toBe(true)
    Array.from(r.plots[0]).slice(5).forEach((v, k) => expect(v).toBeCloseTo(want.plots[0][k + 5], 9))
  })
})
