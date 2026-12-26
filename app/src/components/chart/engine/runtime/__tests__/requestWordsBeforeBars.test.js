// app/src/components/chart/engine/runtime/__tests__/requestWordsBeforeBars.test.js
//
// ─── ⭐⭐ ENGINE 159: WHOSE BARS A REQUEST ASKS FOR, AND WHICH, WHERE THE SCRIPT KEEPS IT IN A NAME ───────────────────────────────────────
//
// The wrapper most published scripts copy, `f_security(sym, res, src) => request.security(sym, res, src[…])[…]`, handed a symbol kept in a
// `var`; a timeframe put together from a number an `if` chooses; and what such a request gives asked for again. Each equals the same
// request written out, in both of the ways a script is run; a symbol or a timeframe that does change from bar to bar is refused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 60000 })
beforeEach(openDoor)
afterEach(closeDoor)

const BARS = walk(7, 400)
const BY_BAR = 'zzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'
const run = (body, more = {}) => paste(`//@version=5\nindicator("a")\n${body}\n`, { bars: BARS, ...more })
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))
const equal = (body, plain) => {
  const want = run(plain)
  expect(want.errors).toEqual({})
  expect(Array.from(want.plots[0]).filter(Number.isFinite).length).toBeGreaterThan(200)
  for (const more of ['', `\n${BY_BAR}`]) {
    const got = run(body + more)
    expect(got.ok, got.reason).toBe(true)
    expect(got.errors).toEqual({})
    expect(Array.from(got.plots[0], (x, i) => [i, x, want.plots[0][i]]).filter(([, x, y]) => !same(x, y)).slice(0, 5)).toEqual([])
  }
}
const WRAP = 'f(_sym, _res, _src) =>\n    request.security(_sym, _res, _src[barstate.isrealtime ? 1 : 0], barmerge.gaps_off, lookahead=barmerge.lookahead_off)[barstate.isrealtime ? 0 : 1]\n'
const ASK = (tf, x) => `request.security(syminfo.tickerid, "${tf}", ${x})`

describe('a symbol kept in a `var`', () => {
  const KEPT = `var string ticker = syminfo.tickerid\n${WRAP}`
  it('handed to a wrapper', () => equal(`${KEPT}plot(f(ticker, "W", high))`, `x = ${ASK('W', 'high')}\nplot(x[1])`))
  it('and what the wrapper gave asked for again, a week above', () => equal(
    `${KEPT}hi = f(ticker, "W", high)\nlo = f(ticker, "W", low)\nrng = hi - lo\nplot(f(ticker, "W", ta.sma(rng, 3)))`,
    `${WRAP}hi = f(syminfo.tickerid, "W", high)\nlo = f(syminfo.tickerid, "W", low)\nrng = hi - lo\nplot(f(syminfo.tickerid, "W", ta.sma(rng, 3)))`))
  it('and on the chart\'s own days, where each request is its value', () => equal(
    `${KEPT}hi = f(ticker, "D", high)\nplot(f(ticker, "D", ta.sma(hi, 3)))`, 'plot(ta.sma(high[1], 3)[1])'))
  it('put together from its parts', () => equal(`var id = syminfo.prefix + ":" + syminfo.ticker\n${WRAP}plot(f(id, "W", high))`, `x = ${ASK('W', 'high')}\nplot(x[1])`))
})

describe('the chart\'s own symbol put together by hand', () => {
  it.each(['syminfo.prefix + ":" + syminfo.ticker', '(syminfo.prefix + ":") + syminfo.ticker'])('%s', (id) => equal(`plot(request.security(${id}, "W", high))`, `plot(${ASK('W', 'high')})`))
  it.each(['syminfo.prefix + ";" + syminfo.ticker', '"BATS" + ":" + syminfo.ticker', 'syminfo.prefix + ":" + "MSFT"', 'syminfo.ticker + ":" + syminfo.prefix'])('⛔ not %s', (id) => {
    expect(run(`plot(request.security(${id}, "W", high))`).ok).toBe(false)
  })
})

describe('⛔ a setting is what the member chose, not what the author wrote', () => {
  const at = (body, inputs) => run(`${body}\n${BY_BAR}`, { inputs })
  const TEXT = 'opt = input.string("Week", options = ["Week", "Month"])\nvar string t = "W"\nif opt == "Month"\n    t := "M"\nplot(request.security(syminfo.tickerid, t, high))'
  const NUMBER = 'n = input.int(1)\nstring t = "W"\nif n > 2\n    t := "M"\nplot(request.security(syminfo.tickerid, t, high))'
  const YES = 'big = input.bool(false)\nstring t = "W"\nif big\n    t := "M"\nplot(request.security(syminfo.tickerid, t, high))'
  it.each([['a text', TEXT, { opt: 'Month' }], ['a number', NUMBER, { n: 5 }], ['a yes or no', YES, { big: true }]])('%s', (_, body, chosen) => {
    const [week, month] = ['W', 'M'].map((tf) => at(`plot(${ASK(tf, 'high')})`).plots[0])
    expect(week).not.toEqual(month)
    const as = (inputs) => { const r = at(body, inputs); expect(r.ok, r.reason).toBe(true); expect(r.errors).toEqual({}); return r.plots[0] }
    expect(as(undefined)).toEqual(week)
    expect(as(chosen)).toEqual(month)
  })
})

describe('picked from a menu of six', () => {
  const MENU = (rest) => `k = input.string("Auto", options = ["Auto", "A", "B", "C", "D", "E"])\ns = k == "A" ? "${rest[0]}" : k == "B" ? "${rest[1]}" : k == "C" ? "${rest[2]}" : k == "D" ? "${rest[3]}" : k == "E" ? "${rest[4]}" : `
  it('a period', () => equal(`${MENU(['1', '5', '60', 'D', '12M'])}timeframe.isintraday and timeframe.period == "1" ? "60" : timeframe.isdaily ? "W" : "M"\nplot(time(s))`, 'plot(time("W"))'))
  it('a period whose change is asked for', () => equal(`${MENU(['1', '5', '60', 'D', '12M'])}timeframe.isdaily ? "W" : "M"\nplot(timeframe.change(s) ? 1 : 0)`, 'plot(timeframe.change("W") ? 1 : 0)'))
  it('the chart\'s own symbol', () => equal(`${MENU(['NVDA', 'MSFT', 'AMD', 'TSLA', 'QQQ'])}syminfo.tickerid\nplot(request.security(s, "W", high))`, `plot(${ASK('W', 'high')})`))
  it('another symbol', () => {
    const got = run(`${MENU(['NVDA', 'MSFT', 'AMD', 'TSLA', 'QQQ'])}"SPY"\nplot(request.security(s, "D", high))`)
    expect(got.ok, got.reason).toBe(true)
    expect(got.def.compute.kind).toBe('ast')
    expect(JSON.stringify(got.def.compute.ast)).toContain('"SPY"')
  })
})

describe('a value a wrapper looks back over, on the chart\'s own bars', () => {
  it('kept from bar to bar by the script', () => equal(
    'g(_sym, _res, _src) =>\n    request.security(_sym, _res, _src[1])\nvar float hi = 0.0\nhi := nz(hi[1]) * 0.5 + high\nplot(g(syminfo.tickerid, "D", ta.sma(hi, 3)))',
    'var float hi = 0.0\nhi := nz(hi[1]) * 0.5 + high\nplot(ta.sma(hi, 3)[1])'))
})

describe('a timeframe the script\'s lines put together', () => {
  const PICK = (word) => `opt = input.string("1", options = ["1", "3"])\n${word}int sel = 0\nif (opt == "1")\n    sel := 1\nif (opt == "3")\n    sel := 3\n`
  it.each(['var ', ''])('from a number an `if` chooses (`%sint sel`)', (word) => equal(
    `${PICK(word)}plot(request.security(syminfo.tickerid, str.tostring(sel) + "W", high))`, `plot(${ASK('W', 'high')})`))
  it('handed to a function', () => equal(
    `${PICK('var ')}adopt(r, s) => request.security(syminfo.tickerid, r, s)\nplot(adopt(str.tostring(sel) + "W", high))`, `plot(${ASK('W', 'high')})`))
  it('⛔ one a price chooses is refused', () => {
    const r = run('var int sel = 1\nif close > open\n    sel := 3\nplot(request.security(syminfo.tickerid, str.tostring(sel) + "W", high))')
    expect(r.ok).toBe(false)
  })
  it('⛔ and one that is another on the first bar', () => {
    const r = run('var int sel = 1\nx = request.security(syminfo.tickerid, str.tostring(sel) + "W", high)\nsel := 3\nplot(x)')
    expect(r.ok).toBe(false)
  })
})
