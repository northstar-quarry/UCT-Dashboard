// app/src/components/chart/engine/runtime/__tests__/engine155Forms.test.js
//
// ENGINE 155 — FORMS PUBLISHED SCRIPTS WRITE THAT STOPPED THEM, each beside the same script written the long way.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { isTradingDay } from '../../../../../lib/marketClock/sessionCalendar.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const BARS = walk(29, 260).filter((b) => isTradingDay(b.t))
const run = (body, v) => paste(`//@version=${v}\nindicator("t", overlay = true)\n${body}`, { bars: BARS })
const drawn = (body, v) => {
  const r = run(body, v)
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  expect(r.errors).toEqual({})
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  expect(row, 'the row is drawn').toBeTruthy()
  return Array.from(r.cols[row.key], (x) => (Number.isFinite(x) ? x : null))
}
const out = (x) => `plot(${x}, title = "out")`
const WEEK = (x) => `request.security(syminfo.tickerid, "W", ${x})`
const same = (rows) => it.each(rows)('%s', (_, v, written, long) => {
  const want = drawn(long, v)
  expect(new Set(want).size, 'the row moves').toBeGreaterThan(5)
  expect(drawn(written, v)).toEqual(want)
})

const KINDS = 'k = input.string("B", "k", options = ["A", "B", "C"])\n'
const ONE = 'a() => [ta.sma(close, 3)]\nb() => [ta.sma(close, 5)]\nc() => [ta.sma(close, 8)]\n'
const TWO = 'a() => [ta.sma(close, 3), 1.0]\nb() => [ta.sma(close, 5), 2.0]\nc() => [ta.sma(close, 8), 3.0]\n'
const NESTED = 'f() =>\n    if k == "A"\n        a()\n    else\n        if k == "B"\n            b()\n        else\n            c()\n'
describe('a function whose last `if` or `switch` hands on what another one hands back', () => {
  same([
    ['one value in brackets', 5, `${KINDS}${ONE}${NESTED}[x] = f()\n${out('x')}`, out('ta.sma(close, 5)')],
    ['…asked for on weeks', 5, `${KINDS}${ONE}${NESTED}[x] = ${WEEK('f()')}\n${out('x')}`, out(WEEK('ta.sma(close, 5)'))],
    ['two values', 5, `${KINDS}${TWO}${NESTED}[x, y] = f()\n${out('x * y')}`, out('ta.sma(close, 5) * 2')],
    ['…asked for on weeks, two of them', 5, `${KINDS}${TWO}${NESTED}[x, y] = ${WEEK('f()')}\n${out('x * y')}`, out(`${WEEK('ta.sma(close, 5)')} * 2`)],
    ['by a `switch` the bars choose', 6, `a() => [high, 1.0]\nb() => [low, 2.0]\nc() => [open, 3.0]\nf(int n) =>\n    switch n\n        0 => a()\n        1 => b()\n        => c()\n[x, y] = f(bar_index % 3)\n${out('x + y')}`,
      out('bar_index % 3 == 0 ? high + 1 : bar_index % 3 == 1 ? low + 2 : open + 3')],
    ['one value in brackets, written there', 5, `f() =>\n    if close > open\n        [close]\n    else\n        [open]\n[x] = f()\n${out('x')}`, out('close > open ? close : open')],
  ])
  it('⛔ arms that hand on different numbers of values are refused by name', () => {
    const r = run(`${KINDS}a() => [close, open]\nb() => close\nf() =>\n    if k == "A"\n        a()\n    else\n        b()\n[x, y] = f()\n${out('x')}`, 5)
    expect(r.ok).toBe(false)
    expect(r.declined ? r.declined.why : r.reason).toContain('yields 1 value where 2 are read')
  })
})

const GAP = 'type G\n    float top = 0.0\n    int at = 0\n'
const SEEN = 'seen(xs, g) =>\n    e = array.get(xs, array.size(xs) - 1)\n    e.top == g.top\n'
describe('a function that asks for a timeframe and is handed a list of records', () => {
  const body = (ask) => `${GAP}${SEEN}var G[] ups = array.new<G>()\ndata(tf) =>\n    h = ${ask}\n    g = G.new(h, bar_index)\n    [h > 1, g]\n`
    + 'mk(tf, a) =>\n    [ok, g] = data(tf)\n    if ok and (array.size(a) == 0 or not seen(a, g))\n        array.push(a, g)\nmk("W", ups)\n'
  same([['the list\'s records are read by their fields', 6, `${body('request.security(syminfo.tickerid, tf, high)')}${out('array.size(ups)')}`,
    `h = ${WEEK('high')}\nvar n = 0\nvar float last = na\nif h > 1 and (n == 0 or h != last)\n    n += 1\n    last := h\n${out('n')}`]])
})

describe('a request for what a record or a list holds, beside functions that name it', () => {
  const BAR = 'type BAR\n    float open = open\n    int index = bar_index\nBAR bar = BAR.new()\n'
  same([
    ['a helper gives the timeframe', 6, `${BAR}wk(string t = "") => t == "" ? "W" : t\nx = request.security(syminfo.tickerid, wk(), bar.open)\n${out('x')}`, out(WEEK('open'))],
    ['a function reads its fields and changes a list of its own', 6,
      `${BAR}var float[] xs = array.new<float>(0)\nf(float[] l) =>\n    l.push(bar.open)\n    l.size()\nn = f(xs)\nx = ${WEEK('bar.open')}\n${out('x + (n - n)')}`, out(WEEK('open'))],
    ['a function has a parameter of the list\'s name', 6,
      `type T\n    float[] own = na\nvar float[] gs = array.new<float>(0)\ngs.push(close)\ngive(T t, float[] gs) =>\n    t.own := gs\nvar T t = T.new()\ngive(t, array.new<float>(2))\n`
        + `x = ${WEEK('gs')}\n${out('na(x) ? na : x.size()')}`, out(WEEK('bar_index + 1'))],
  ])
  it('⛔ a function that writes a field of the record still stops the request, by name', () => {
    const r = run(`${BAR}f() =>\n    bar.open := 5\n    1\nn = f()\nx = ${WEEK('bar.open')}\n${out('x + n')}`, 6)
    expect(r.ok).toBe(false)
  })
})

const FROM = 'var int[] t = array.new<int>(0)\nt.push(bar_index)\nif t.size() > 4\n    t.shift()\n'
const SUM = '(bar_index >= 3 ? 4 * bar_index - 6 : bar_index * (bar_index + 1) / 2)'
describe('a `for … in` whose body asks its list a number', () => {
  same([
    ['handed to a function', 6, `${FROM}f(string a, int n) => n\ns = 0\nfor v in t\n    s += v + f("n", t.size()) - t.size()\n${out('s')}`, out(SUM)],
    ['…of a function\'s call in a call, and by a method on something else', 6,
      `${FROM}type L\n    int n = 0\nmethod log(L d, string a, int n) =>\n    d.n += n\n    n\nk(string a, int n) => n\nvar L d = L.new()\ns = 0\nfor [i, v] in t\n    s += v + d.log("n", k("m", array.size(t))) - t.size()\n${out('s')}`, out(SUM)],
    ['and calls one that has a name like the list\'s', 6, `${FROM}g(int v) =>\n    t = v * 2\n    t += 1\n    t\ns = 0\nfor v in t\n    s += g(v)\n${out('s')}`, out(`${SUM} * 2 + math.min(bar_index + 1, 4)`)],
  ])
  it.each([
    ['a method that sorts the list it is handed', 'type L\n    int n = 0\nmethod log(L d, int[] xs) =>\n    xs.sort()\n    d.n += 1\n    1\nvar L d = L.new()\n', 'd.log(t)'],
    ['a function that sorts it by its name', 'g(int v) =>\n    t.sort()\n    v\n', 'g(v)'],
  ])('⛔ %s is refused', (_, defs, call) => {
    const r = run(`${FROM}${defs}s = 0\nfor v in t\n    s += ${call}\n${out('s')}`, 6)
    expect(r.ok).toBe(false)
    expect(r.declined ? r.declined.why : r.reason).toMatch(/list it walks|loop/)
  })
})

const KV = 'kv(string k, string v) => 100.0\nkv(string k, int v) => 10.0\nkv(string k, float v) => 1000.0\nkv(string k, bool v) => 1.0\n'
describe('functions of one name, told apart by kinds that come several at a time', () => {
  it.each([
    ['a function\'s two', 'two() => [close, bar_index]\n[a, b] = two()\n', '1010'],
    ['a `switch`\'s arms', '[a, b] = switch bar_index % 2\n    0 => [bar_index, close > open]\n    => [bar_index - 1, true]\n', '11'],
    ['whole numbers in one arm and prices in the other', '[a, b] = switch bar_index % 2\n    0 => [close, close > open]\n    => [1, true]\n', '1001'],
    ['a request\'s', `[a, b] = ${WEEK('[close, close > open]')}\n`, '1001'],
  ])('%s', (_, body, want) => {
    const got = drawn(`${KV}${body}${out('kv("", a) + kv("", b)')}`, 6)
    expect(new Set(got)).toEqual(new Set([Number(want)]))
  })
  it('a counter that counts from one whole number to another', () => {
    const got = drawn(`${KV}s = 0.0\nfor i = 0 to 2\n    s += kv("", i)\nfor int j = 3 to 1\n    s += kv("", j)\n${out('s')}`, 6)
    expect(new Set(got)).toEqual(new Set([60]))
  })
})

describe('a name changed by what a block gives', () => {
  same([
    ['`*= switch`', 6, `x = close\nx *= switch\n    close > open => 2\n    => 3\n${out('x')}`, out('close * (close > open ? 2 : 3)')],
    ['`-= if … else if … else`', 6, `x = close\nx -= if close > open\n    2\nelse if close < open\n    3\nelse\n    1\n${out('x')}`, out('close - (close > open ? 2 : close < open ? 3 : 1)')],
    ['in an `if` of a function, with a line after it', 6, `f(float v) =>\n    float p = v\n    if v > open\n        p += switch\n            close > 100 => 2\n            => -3\n        p := p * 2\n    p\n${out('f(close)')}`,
      out('close > open ? (close + (close > 100 ? 2 : -3)) * 2 : close')],
    ['twice in a loop, the name itself read by the block', 6, `f() =>\n    s = 0.0\n    for i = 0 to 3\n        s += switch\n            s > close => 1\n            => close\n        s -= switch\n            i > 1 => 2\n            => 0\n    s\n${out('f()')}`,
      `s = 0.0\nfor i = 0 to 3\n    a = s > close ? 1 : close\n    s := s + a\n    b = i > 1 ? 2 : 0\n    s := s - b\n${out('s')}`],
    ['the last line of a function hands it back', 6, `f() =>\n    s = close\n    s += switch\n        close > open => 1\n        => 2\n${out('f()')}`, out('close + (close > open ? 1 : 2)')],
  ])
})

describe('lists with no type written, and arms that make them', () => {
  same([
    ['`b.fill(0), c.fill(0)` ends an arm', 6,
      `method m(array<float> a, b, c) =>\n    if close > open\n        a.fill(0), b.fill(0), c.fill(close)\n    else\n        a.fill(1), b.fill(1), c.fill(open)\na = array.new<float>(3, 2.0)\nb = array.new<float>(3, 2.0)\nc = array.new<float>(3, 2.0)\na.m(b, c)\n${out('c.get(2) + b.get(1)')}`,
      out('close > open ? close : open + 1')],
    ['`up => array.from(…)` above a default arm, by two lengths', 6,
      `f(int k, bool up) =>\n    if k == 1\n        switch\n            up => array.from(1, 2, 3, 4)\n            => array.from(4, 3, 2, 1)\n    else\n        switch\n            up => array.from(5, 6)\n            => array.from(6, 5)\n${out('f(1 + bar_index % 2, close > open).get(0) + bar_index')}`,
      out('(bar_index % 2 == 0 ? (close > open ? 1 : 4) : close > open ? 5 : 6) + bar_index')],
  ])
})

describe('a label picked by a `switch` over a timeframe', () => {
  const LB = 'lb(string tf) =>\n    switch tf\n        "1" => "M1"\n        "1D" => "D1x"\n        => tf\n'
  same([['left at the chart\'s own by a setting, handed on by another function', 6,
    `type S\n    int n = 0\n    string lab = ""\n${LB}i1 = input.timeframe("", "a")\nr1 = i1 == "" ? timeframe.period : i1\nup(S s, bool on, string l, string tf) =>\n    if on and close > open\n        s.n += 1\n        s.lab := l + tf\n`
      + `var S s1 = S.new()\nup(s1, true, lb(r1), r1)\n${out('s1.n * 10 + str.length(s1.lab)')}`,
    `var n = 0\nvar k = 0\nif close > open\n    n += 1\n    k := 3 + str.length(timeframe.period)\n${out('n * 10 + k')}`]])
})

const PICK = 'pick() =>\n    r = "D"\n    for x in array.from("D", "W", "M")\n        if timeframe.in_seconds(x) > timeframe.in_seconds(timeframe.period)\n            r := x\n            break\n    r\n'
describe('a timeframe the script works out by lines', () => {
  same([
    ['a loop that stops at the first that fits, handed to a function', 6, `${PICK}g(tf) => request.security(syminfo.tickerid, tf, close)\n${out('g(pick())')}`, out(WEEK('close'))],
    ['an `if` chain on the seconds of the chart', 6, `t = "D"\nif timeframe.in_seconds() >= 86400\n    t := "W"\ng(tf) => request.security(syminfo.tickerid, tf, close)\n${out('g(t)')}`, out(WEEK('close'))],
  ])
})
