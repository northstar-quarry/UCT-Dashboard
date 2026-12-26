// app/src/components/chart/engine/runtime/__tests__/engine153Lengths.test.js
//
// ENGINE 153 — A LENGTH, AN OFFSET OR A SESSION THAT THE SCRIPT'S OWN LINES SETTLE BEFORE BAR 0 (`foldedByParts`), in the shapes published
// scripts write. Each is drawn beside the same script with the number (or the text) written in.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const BARS = walk(29, 160)
const head = (v) => (v < 5 ? `//@version=${v}\nstudy("t", overlay = true)` : `//@version=${v}\nindicator("t", overlay = true)`)
const run = (body, v) => paste(`${head(v)}\n${body}`, { bars: BARS })
const drawn = (body, v) => {
  const r = run(body, v)
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  expect(row, 'the row is drawn').toBeTruthy()
  return Array.from(r.cols[row.key], (v2) => (Number.isFinite(v2) ? v2 : null))
}
const out = (x) => `plot(${x}, title = "out")`
const same = (rows) => it.each(rows)('%s', (_, v, written, long) => {
  const want = drawn(long, v)
  expect(new Set(want).size, 'the row moves').toBeGreaterThan(1)
  expect(drawn(written, v)).toEqual(want)
})

const CLS = 'cls(int m) =>\n    int c = 0\n    if m <= 60\n        c := 1\n    else if m <= 240\n        c := 2\n    else\n        c := 3\n    c\n'

describe('a length the script settles, part by part', () => {
  same([
    ['a `switch` over a key its own function gives', 6, `${CLS}int k = cls(timeframe.in_seconds() / 60)\nint a = switch k\n    1 => 5\n    2 => 9\n    => 13\nb = input.bool(false, "b")\nn = b ? 20 : a\n${out('ta.ema(close, n)')}`,
      out('ta.ema(close, 13)')],
    ['one-line functions in functions, over the chart\'s own period', 3,
      `mi() => (isintraday ? 1.0 : (isdaily ? 1440.0 : isweekly ? 10080.0 : 43320.0))\nmd() => mi() / 1440.0\ngm(_a, _d) => (_a / (_d ? md() : mi())) / interval\n`
      + `gl(l, a, u) => round(l * gm(a, u))\nn = gl(input(20.0), 1, input(true))\nma(_s, _l) => sma(_s, _l)\n${out('ma(close, n)')}`, out('sma(close, 20)')],
    ['the arm the chart does not take has no value to give', 3,
      `i1 = input(60)\ni2 = input(50)\nn = isintraday and interval >= i1 ? i2 / interval * 7 : isintraday and interval < 60 ? 60 / interval * 24 * 7 : 7\n${out('ema(rsi(close, n), n)')}`,
      out('ema(rsi(close, 7), 7)')],
    ['a `var` written on the first bar only, handed to a loop', 5,
      `u = input.int(5, "u")\no = input.string("One", "o", options = ["One", "Two"])\nvar int x = u\nif barstate.isfirst\n    if o == "One"\n        x := 7\n    else if o == "Two"\n        x := 9\n`
      + `f(float s, simple int n) =>\n    float w = 0.\n    for i = 0 to n\n        w += nz(s[i])\n    w\n${out('f(close, x)')}`,
      `f(float s, simple int n) =>\n    float w = 0.\n    for i = 0 to n\n        w += nz(s[i])\n    w\n${out('f(close, 7)')}`],
    ['…nor one the bars decide', 5, `${CLS}int a = switch cls(timeframe.in_seconds() / 60)\n    1 => bar_index\n    => 7\n${out('ta.ema(close, a)')}`, out('ta.ema(close, 7)')],
    ['a quotient that is whole', 5, `g(x) =>\n    int r = 0\n    if timeframe.isdaily\n        r := x\n    else\n        r := x * 2\n    r\n${out('ta.sma(close, g(8) / 2)')}`, out('ta.sma(close, 4)')],
    ['`iff` choosing a session, handed through a function', 4,
      `d = input(0)\nl = iff(d == 0, "0000-2359", "0100-0200")\ninr(res, sess) => time(res, sess) != 0\n${out('inr(timeframe.period, l) ? high : low')}`,
      `inr(res, sess) => time(res, sess) != 0\n${out('inr(timeframe.period, "0000-2359") ? high : low')}`],
    ['`iff` choosing a session, read where it stands', 4,
      `d = input(0)\nl = iff(d == 0, "0000-2359", "0100-0200")\n${out('time(timeframe.period, l) != 0 ? high : low')}`,
      out('time(timeframe.period, "0000-2359") != 0 ? high : low')],
    ['a length its own function changes from bar to bar is the bar\'s', 5, `g(x) => close > open ? x : x + 1\n${out('ta.sma(close, g(8))')}`,
      `a = ta.sma(close, 8)\nb = ta.sma(close, 9)\n${out('close > open ? a : b')}`],
  ])
})

// (a list the run fills: the row is the run's, never the plain columns')
const RUN = (x) => `var zz = array.new_float(0)\narray.push(zz, ${x})\n${out('array.get(zz, array.size(zz) - 1)')}`
const NY = '"America/New_York"'
const STAMP = (z) => `hour(time, ${z}) * 100 + dayofmonth(time, ${z}) + (time - timestamp(${z}, year(time, ${z}), month(time, ${z}), dayofmonth(time, ${z}), 0, 0, 0)) / 1000`
describe('a zone, a text default and a list the script\'s lines give', () => {
  same([
    ['a zone the bars choose (New York\'s own offset, worked out from the date)', 6,
      `f() =>\n    int m = month(time, ${NY})\n    bool e = false\n    if m > 3 and m < 11\n        e := true\n    e ? "UTC-4" : "UTC-5"\nk = input.string("Auto", "k", options = ["Auto", "EDT"])\n`
        + `tz = switch k\n    "EDT" => "UTC-4"\n    => f()\n${out(STAMP('tz'))}`,
      `s = month(time, ${NY}) > 3 and month(time, ${NY}) < 11\na = ${STAMP('"UTC-4"')}\nb = ${STAMP('"UTC-5"')}\n${out('s ? a : b')}`],
    ['a zone a setting writes again, the exchange\'s among them', 5,
      `z = input.string("UTC", "z", options = ["UTC", "own"])\no = input.int(1, "o")\ntz = z\nif z == "own"\n    tz := syminfo.timezone\nelse if z == "UTC"\n    s = str.tostring(o)\n    if o >= 0\n        s := "+" + s\n    tz := "UTC" + s\n${out(STAMP('tz'))}`,
      out(STAMP('"UTC+1"'))],
    ['a `var` that is a text, as a setting\'s default', 5, `var string s = "one\\n" + "two"\nvar string t = input.text_area(defval = s, title = "t")\n${RUN('close * str.length(t)')}`, RUN('close * 7')],
    ['`wpr` with a length its function takes', 5, `f(n) =>\n    w = ta.wpr(n)\n    [w, n]\n[a, b] = f(14)\n${RUN('a')}`, RUN('ta.wpr(14)')],
    ['…and as v4 writes it', 4, `f(n) =>\n    w = wpr(n)\n    [w, n]\n[a, b] = f(9)\n${RUN('a')}`, RUN('wpr(9)')],
    ['`array.some` over comparisons a function hands back', 6, `g(a) => a > open\nx = g(close)\ny = g(hl2)\nar = array.from(x, y)\n${out('array.some(ar) ? high : low')}`, out('close > open or hl2 > open ? high : low')],
    ['`array.every` over a list its function is handed', 6, `f(l) => array.every(l)\nar = array.new_bool(0)\narray.push(ar, close > open)\n${out('f(ar) ? high : low')}`, out('close > open ? high : low')],
  ])
  it('⛔ `array.some` over prices is still refused by name', () => {
    expect(run(`ar = array.from(close, open)\n${out('array.some(ar) ? 1 : 0')}`, 5).ok).toBe(false)
  })
})

describe('⛔ what is not settled is not guessed', () => {
  it.each([
    ['a `var` written on the first bar, read above the write', 'var int x = 3\ny = ta.ema(close, x)\nif barstate.isfirst\n    x := 7\nplot(y, title = "out")'],
    ['…and one an `else` writes on every later bar', 'var int x = 3\nif barstate.isfirst\n    x := 7\nelse\n    x := 9\nplot(ta.ema(close, x), title = "out")'],
    ['a key the bar decides', `${CLS}int a = switch cls(close > open ? 5 : 500)\n    1 => 5\n    => 13\nplot(ta.ema(close, a), title = "out")`],
  ])('%s', (_, body) => {
    const r = run(body, 5)
    expect(r.ok).toBe(false)
  })
  it('a quotient that leaves a fraction on the way (T17: two versions read `7 / 2 * 2` two ways)', () => {
    expect(run(`g(x) => timeframe.isdaily ? x : close\n${out('ta.ema(close, g(7) / 2 * 2)')}`, 5).ok).toBe(false)
    expect(run(`g(x) => timeframe.isdaily ? x : close\n${out('ta.ema(close, g(8) / 2 * 2)')}`, 5).ok).toBe(true)
  })
})
