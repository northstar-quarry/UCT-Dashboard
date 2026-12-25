// app/src/components/chart/engine/runtime/__tests__/engine153.test.js
//
// ENGINE 153 — THE PAST OF A VALUE, WHEREVER IT IS READ, and four forms published scripts write. Every row is drawn beside the same thing
// written the long way round. (`hist-check-526` holds the shapes as TradingView draws them.)
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { heldPlotHandle } from '../../ast/pine.js'

beforeAll(openDoor)
afterAll(closeDoor)

const BARS = walk(11, 160)
const drawn = (body, head = '//@version=5\nindicator("t")') => {
  const r = paste(`${head}\n${body}`, { bars: BARS, supply: { SPY } })
  expect(r.ok, r.reason).toBe(true)
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  expect(row, 'the row is drawn').toBeTruthy()
  return Array.from(r.cols[row.key], (v) => (Number.isFinite(v) ? v : null))
}
const beside = (written, long) => {
  const want = drawn(long)
  expect(new Set(want).size, 'the row moves').toBeGreaterThan(2)
  expect(drawn(written)).toEqual(want)
}
const T = 't = close > open ? "up" : low < low[1] ? "down" : "flat"\nk = close > open ? 1 : low < low[1] ? 2 : 3\n'
const SPY = walk(5, 160)
const W = 'w = request.security("AMEX:SPY", timeframe.period, close)\n'

describe('the past of a text, a colour or a request, read in a block', () => {
  it.each([
    ['a text in an `if`: bars, not runs', `${T}float r = 0\nif high > high[1]\n    r := t != t[1] ? 1 : 2\nplot(r + close, "out")`,
      `${T}plot((high > high[1] ? (k != k[1] ? 1 : 2) : 0) + close, "out")`],
    ['a text two blocks down, three bars back', `${T}float r = 0\nif high > high[1]\n    if t[3] == "up"\n        r := 1\nplot(r + close, "out")`,
      `${T}plot((high > high[1] and k[3] == 1 ? 1 : 0) + close, "out")`],
    ['a colour in an `if`', 'c = close > open ? color.teal : color.maroon\nfloat r = 0\nif high > high[1]\n    r := c == c[1] ? 1 : 2\nplot(r + close, "out")',
      'u = close > open\nplot((high > high[1] ? (u == u[1] ? 1 : 2) : 0) + close, "out")'],
    ['a request at a loop\'s counter', `${W}s = 0.0\nfor i = 0 to 4\n    s := s + w[i]\nplot(s, "out")`, `${W}plot(0.0 + w + w[1] + w[2] + w[3] + w[4], "out")`],
    ['a request in an `if`', `${W}float r = 0\nif close > open\n    r := w[2]\nplot(r, "out")`, `${W}plot(close > open ? w[2] : 0, "out")`],
    ['a request in an `if`, beside a list', `${W}a = array.new<float>()\na.push(close)\nvar float r = 0\nif close > open\n    r := w[2] + a.get(0)\nplot(r, "out")`,
      `${W}q = w[2] + close\nvar float r = 0\nr := close > open ? q : r\nplot(r, "out")`],
  ])('%s', (_, written, long) => beside(written, long))
  it('and in a version 3 script, whose loops keep no line of their own', () => {
    const old = '//@version=3\nstudy("t")\nw = security("AMEX:SPY", period, close)\n'
    const want = drawn('plot(0.0 + w + w[1] + w[2], title="out")', old)
    expect(new Set(want).size).toBeGreaterThan(20)
    expect(drawn('s = 0.0\nfor i = 0 to 2\n    s := s + w[i]\nplot(s, title="out")', old)).toEqual(want)
  })
})

describe('a block chosen by a setting runs on every bar: its values have a past', () => {
  it.each([['if true', ''], ['if show', 'show = input.bool(true)\n']])('`%s`', (head, before) => {
    // (the list keeps the script in the run, where a block needs a line of its own to keep a past on)
    beside(`${before}a = array.new<float>()\nvar float r = 0\n${head}\n    a.push(close - open)\n    a.push(a.get(0))\n    float s = a.sum()\n    bool nd = bool(ta.change(time("W")))\n    r := ta.change(s + high) + (s + low)[2]\n    if nd\n        r := r + 1000\n`
      + 'plot(r, "out")', 's = (close - open) * 2\nnd = bool(ta.change(time("W")))\nplot(ta.change(s + high) + (s + low)[2] + (nd ? 1000 : 0), "out")')
  })
})

describe('a length worked out from a setting', () => {
  it.each(['mom', 'roc', 'change'])('`ta.%s(close, n - 1)`', (fn) => beside(`n = input.int(9)\nplot(ta.${fn}(close, n - 1), "out")`, `plot(ta.${fn}(close, 8), "out")`))
})

describe('`var p = plot(…)`: the handle is fixed, the plot is drawn', () => {
  it('its line and the band on it', () => {
    beside('var p = plot(high - low, "out")\nvar q = plot(0, "zero")\nfill(p, q, color.new(color.red, 80))', 'plot(high - low, "out")')
    const rows = (v) => paste(`//@version=5\nindicator("t")\n${v}p = plot(high, "a")\n${v}q = plot(low, "b")\nfill(p, q, color.new(color.red, 80))`,
      { bars: BARS }).built.definition.plots
    expect(rows('').some((x) => x.fill)).toBe(true)
    expect(rows('var ')).toEqual(rows(''))
  })
  it('CONTROL: a value, an alert and a drawing are no plot handle', () => {
    const toks = (...v) => v.map((value) => (/^[A-Za-z_]/.test(value) ? { kind: 'ident', value } : { kind: 'punct', value }))
    expect(heldPlotHandle(toks('var', 'p', '=', 'plot', '('))).toBe(true)
    expect(heldPlotHandle(toks('var', 'p', '=', 'hline', '('))).toBe(true)
    expect(heldPlotHandle(toks('p', '=', 'plot', '('))).toBe(false)
    expect(heldPlotHandle(toks('var', 'p', '=', 'close'))).toBe(false)
    expect(heldPlotHandle(toks('var', 'p', '=', 'line.new', '('))).toBe(false)
  })
})
