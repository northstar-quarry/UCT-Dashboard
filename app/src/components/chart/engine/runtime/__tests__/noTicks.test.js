// app/src/components/chart/engine/runtime/__tests__/noTicks.test.js
//
// ENGINE 155: what a script writes for a chart of ticks, on a chart that has none (`hist-check-634`, NYSE:RDDT 1D, read 2026-12-25); a helper of a
// request whose last line is `x = switch …`; and a timeframe picked by settings among some we do not hold.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const BARS = walk(47, 160)
const V6 = '//@version=6\nindicator("t")\n'
const column = (r) => Array.from(r.cols[r.built.definition.plots.find((p) => p.label === 'out').key], (v) => (Number.isFinite(v) ? v : null))
const out = (src) => {
  const r = paste(src, { bars: BARS })
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  return column(r)
}
const stops = (src) => { const r = paste(src, { bars: BARS }); expect(r.ok).toBe(false); return r }
const plot = (x) => `plot(${x}, title = "out")\n`

describe('`bid`, `ask` and `timeframe.isticks`', () => {
  it('hist-check-634, every item on every bar', () => {
    const { verdict } = gradeCapture(loadCapture(path.join(DIR, 'hist-check-634-rddt-1d-2026-12-25.json')).capture, { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
  it('both are missing', () => {
    expect(out(`${V6}${plot('nz(bid, -1) + nz(ask[1], -2)')}`)).toEqual(BARS.map(() => -3))
  })
  it.each([
    ['a name the script gives a value', 'float bid = low\nask = high\n', 'ask - bid', (b) => b.h - b.l],
    ['parameters', 'f(float bid, ask) => ask - bid\n', 'f(low, high)', (b) => b.h - b.l],
    ['fields of a record', 'type Quote\n    float bid\n    float ask\nq = Quote.new(low, high)\n', 'q.ask - q.bid', (b) => b.h - b.l],
    ['what a call hands back', 'f() => [low, high]\n[bid, ask] = f()\n', 'ask - bid', (b) => b.h - b.l],
  ])('CONTROL: %s keeps its own meaning', (_, lines, value, want) => {
    expect(out(`${V6}${lines}${plot(value)}`)).toEqual(BARS.map(want))
  })
  it('⛔ v5 has neither: refused by name', () => { stops(`//@version=5\nindicator("t")\n${plot('bid')}`) })
  const inside = (body) => `${V6}f() =>\n    var float n = 0.0\n${body}    n\n`
  it.each([
    ['an `else`', '    if timeframe.isticks\n        n := ask\n        n += request.security("", "1T", close)\n    else\n        n += 1\n', (i) => i + 1],
    ['an `else if`', '    if timeframe.isticks\n        n := ask\n    else if bar_index % 2 == 0\n        n += 1\n    else\n        n += 2\n', (i) => i + 1 + Math.floor((i + 1) / 2)],
    ['no `else`', '    n += 1\n    if timeframe.isticks\n        n := -1\n', (i) => i + 1],
    ['an arm of a `switch`', '    d = switch\n        timeframe.isticks => ta.change(request.security("", "1T", time))\n        => 1.0\n    n += d\n', (i) => i + 1],
  ])('a block for ticks never runs: %s', (_, body, want) => {
    expect(out(`${inside(body)}${plot('f()')}`)).toEqual(BARS.map((_b, i) => want(i)))
  })
  it('nor inside a request, where the block asks for other bars', () => {
    const body = '    if timeframe.isticks\n        n += request.security("", "1T", close)\n    else\n        n += close\n'
    expect(out(`${inside(body)}${plot('request.security(syminfo.tickerid, "W", f())')}`))
      .toEqual(out(`${inside('    n += close\n')}${plot('request.security(syminfo.tickerid, "W", f())')}`))
  })
  it('CONTROL: `not timeframe.isticks`, and a test beside it, are read as they stand', () => {
    expect(out(`${V6}x = 0.0\nif not timeframe.isticks\n    x := 1\nelse\n    x := 2\nif timeframe.isticks or close > open\n    x += 10\nelse\n    x += 20\n${plot('x')}`))
      .toEqual(BARS.map((b) => (b.c > b.o ? 11 : 21)))
  })
})

describe('a helper of a request whose last line names the value of a block', () => {
  const ARMS = '        close > open => 1\n        close > close[1] => 2\n        => f\n'
  const kept = (side) => `${V6}${side}g() =>\n    var float b = 0.0\n    b := pc(b) + 1\n    b\n`
  const bare = kept(`pc(float f) =>\n    switch\n${ARMS}`)
  it('`x = switch …` is the bare `switch`', () => {
    const want = out(`${bare}${plot('request.security(syminfo.tickerid, "W", g())')}`)
    expect(new Set(want).size).toBeGreaterThan(3)
    expect(out(`${kept(`pc(float f) =>\n    float r = switch\n${ARMS}`)}${plot('request.security(syminfo.tickerid, "W", g())')}`)).toEqual(want)
  })
  it('and `x = if …`, with its `else if` and its `else`', () => {
    const want = out(`${bare}${plot('request.security(syminfo.tickerid, "W", g())')}`)
    const side = 'pc(float f) =>\n    r = if close > open\n        1\n    else if close > close[1]\n        2\n    else\n        f\n'
    expect(out(`${kept(side)}${plot('request.security(syminfo.tickerid, "W", g())')}`)).toEqual(want)
  })
})

describe('a timeframe picked among some we do not hold', () => {
  const week = () => out(`${V6}${plot('request.security(syminfo.tickerid, "W", ta.sma(close, 3))')}`)
  const get = 'g(string t) => request.security(syminfo.tickerid, t, ta.sma(close, 3))\n'
  it.each([
    ['a `switch`', 'u = input.bool(false)\ntf = switch\n    u => "1T"\n    timeframe.isdaily => "W"\n    => "60"\n'],
    ['an `if`', 'u = input.bool(false)\ntf = if u\n    "1T"\nelse if timeframe.isdaily\n    "W"\nelse\n    "60"\n'],
    ['a setting kept under a second name', 'u = input.bool(false)\nw = u\nvar tf = switch\n    w => "1T"\n    => "W"\n'],
  ])('%s: only what the settings pick is asked for', (_, lines) => {
    const want = week()
    expect(out(`${V6}${lines}${plot('request.security(syminfo.tickerid, tf, ta.sma(close, 3))')}`)).toEqual(want)
    // (the helper stands above the settings it goes by)
    expect(out(`${V6}${get}${lines}${plot('g(tf)')}`)).toEqual(want)
  })
  it('⛔ a test the settings do not fix leaves every arm in: one we do not hold stops the script', () => {
    stops(`${V6}tf = switch\n    close > open => "1T"\n    => "W"\n${plot('request.security(syminfo.tickerid, tf, close)')}`)
    stops(`${V6}u = input.bool(false)\nif close > open\n    u := true\ntf = switch\n    u => "1T"\n    => "W"\n${plot('request.security(syminfo.tickerid, tf, close)')}`)
  })
  it('CONTROL: a setting the script writes again picks on the bar', () => {
    const lines = 'u = input.bool(false)\nif close > open\n    u := true\n'
    const ask = (tf) => `request.security(syminfo.tickerid, ${tf}, close)`
    expect(out(`${V6}${lines}tf = switch\n    u => "M"\n    => "W"\n${plot(ask('tf'))}`))
      .toEqual(out(`${V6}m = ${ask('"M"')}\nw = ${ask('"W"')}\n${plot('close > open ? m : w')}`))
  })
  // (engine 159 reads which period each call picks; before it the script stopped)
  it('⛔ a parameter that has the name of a setting is the parameter: each call picks its own period, never the setting\'s', () => {
    const src = (on) => `${V6}u = input.bool(false)\nh(bool u) =>\n    tf = switch\n        u => "M"\n        => "W"\n    request.security(syminfo.tickerid, tf, close)\n${plot(`h(${on})`)}`
    const asked = (tf) => out(`${V6}${plot(`request.security(syminfo.tickerid, "${tf}", close)`)}`)
    expect(asked('M')).not.toEqual(asked('W'))
    expect(out(src('true'))).toEqual(asked('M'))
    expect(out(src('false'))).toEqual(asked('W'))
  })
})
