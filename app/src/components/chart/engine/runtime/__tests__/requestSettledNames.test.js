// app/src/components/chart/engine/runtime/__tests__/requestSettledNames.test.js
//
// ─── ⭐⭐⭐ ENGINE 138 — WHICH BARS A REQUEST READS, WHERE THE SCRIPT CHOOSES THEM BEFORE THE FIRST BAR ───────────────
//
// `request.security(syminfo.tickerid, tf, …, lookahead = …)` refused with "the realtime half of this alignment is not
// measured yet" whenever the request's reader had no answer for `tf`, look-ahead or not. Four spellings of a timeframe
// that is one text for the whole run had none:
//   * a parameter of the function the request is in (`prev(t) => request.security(syminfo.tickerid, t, high[1], …)`);
//   * a name the script's lines choose (`tf = switch pick`, `tf = "M"` then `if` / `else if` writing it, a function whose
//     body is such lines, a field of a settings object);
//   * a text put together from settled parts (`str.tostring(n) + "W"`);
//   * a parameter with the name of something the main program holds.
// Each IS the text it settles to, so every rail compares the script with the same request WRITTEN with that text, on the
// run's own values. What is not one text before the first bar stays refused, and the refusal names what stops it.

import { describe, it, expect, beforeEach } from 'vitest'
import { computeRuntimeColumns, probeRuntimeProgram, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

const LF = String.fromCharCode(10)
/** 130 weekday sessions from a Monday: 26 weeks, six months. */
const CHART = Array.from({ length: 130 }, (_, i) => {
  const c = 100 + i + (i % 3) * 0.5 - (i % 7) * 2.25
  return { t: new Date(Date.UTC(2026, 0, 5 + Math.floor(i / 5) * 7 + (i % 5))).toISOString().slice(0, 10),
    o: c - 0.25, h: c + 1 + (i % 4) * 0.1, l: c - 1 - (i % 5) * 0.1, c, v: 1000 + i }
})
const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }
const script = (...lines) => ['//@version=5', 'indicator("settled names", overlay=true)', ...lines].join(LF)
const run = (source, keys = ['a']) => {
  resetRuntimeSessions()
  const outputs = Object.fromEntries(keys.map((k, i) => [k, i]))
  const doc = { id: 'names', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:names', outputs, source } }
  const out = computeRuntimeColumns(doc, CHART, ctx)
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.from(v)]))
}
const refusal = (source) => {
  const p = probeRuntimeProgram(source)
  expect(p.ok, 'refused').toBe(false)
  return String(p.refusal.message)
}
const ON = 'lookahead=barmerge.lookahead_on'
const req = (tf, value = 'high[1]', look = ON) => `request.security(syminfo.tickerid, ${tf}, ${value}, ${look})`
const written = Object.fromEntries(['W', 'M', 'D'].map((c) => [c, run(script(`plot(${req(`"${c}"`)})`)).a]))
/** The script reads what `"code"` written in the request reads, and the three codes are three different reads. */
const reads = (code, ...lines) => expect(run(script(...lines)).a).toEqual(written[code])

describe('the comparison itself', () => {
  it('the previous week, the previous month and yesterday are three different series, and the week is the one by hand', () => {
    expect(written.W).not.toEqual(written.M)
    expect(written.W).not.toEqual(written.D)
    for (let i = 5; i < CHART.length; i += 1) {
      const k = Math.floor(i / 5) - 1
      expect(written.W[i]).toBe(Math.max(...CHART.slice(k * 5, k * 5 + 5).map((b) => b.h)))
    }
  })
})

describe('a request with look-ahead in a function that is handed its timeframe', () => {
  it('each call reads the bars it passes', () => {
    const out = run(script(`prev(t) => ${req('t')}`, 'plot(prev("W"))', 'plot(prev("M"))'), ['a', 'b'])
    expect(out.a).toEqual(written.W)
    expect(out.b).toEqual(written.M)
  })
  it('and `lookahead_off` written out is no look-ahead at all', () => {
    const off = 'lookahead=barmerge.lookahead_off'
    expect(run(script(`last(t) => ${req('t', 'close', off)}`, 'plot(last("W"))')).a)
      .toEqual(run(script('plot(request.security(syminfo.tickerid, "W", close))')).a)
  })
  it('a parameter named like a value the main program holds is still its argument', () => {
    reads('W', 'tf = close > open ? "D" : "M"', `prev(tf) => ${req('tf')}`, 'plot(prev("W"))', 'plot(tf == "D" ? 1 : 0)')
    // (and the name of an argument in the body keeps its word)
    reads('M', 'var timeframe = close > open ? "D" : "W"',
      `prev(timeframe) => request.security(symbol = syminfo.tickerid, timeframe = timeframe, expression = high[1], ${ON})`, 'plot(prev("M"))')
  })
  it('a name chosen by the script is handed on as its text', () => {
    reads('M', 'pick = input.string("Monthly", "P", options=["Weekly", "Monthly"])', 'tf = switch pick', '    "Weekly" => "W"', '    => "M"',
      `prev(t) => ${req('t')}`, 'plot(prev(tf))')
  })
  it('⛔ a text that changes from bar to bar is refused, and the refusal says whose', () => {
    const msg = refusal(script(`prev(t) => ${req('t')}`, 'plot(prev(close > open ? "W" : "M"))'))
    expect(msg).toContain('its timeframe `t` is not the same fixed value at a call of the function this request is in')
    expect(msg).not.toMatch(/realtime half/)
  })
})

describe('a timeframe the script\'s lines choose', () => {
  const PICK = (def) => `pick = input.string("${def}", "P", options=["Daily", "Weekly", "Monthly"])`
  const chain = ['tf = "D"', 'if pick == "Weekly"', '    tf := "W"', 'else if pick == "Monthly"', '    tf := "M"']
  for (const [def, code] of [['Daily', 'D'], ['Weekly', 'W'], ['Monthly', 'M']]) {
    it(`"${def}": a \`switch\`, an \`if\` chain with no \`else\`, and a chain in a function read "${code}"`, () => {
      reads(code, PICK(def), 'tf = switch pick', '    "Weekly" => "W"', '    "Monthly" => "M"', '    => "D"', `plot(${req('tf')})`)
      reads(code, PICK(def), 'tf = switch', '    pick == "Weekly" => "W"', '    pick == "Monthly" => "M"', '    => "D"', `plot(${req('tf')})`)
      reads(code, PICK(def), 'tf = if pick == "Weekly"', '    "W"', 'else if pick == "Monthly"', '    "M"', 'else', '    "D"', `plot(${req('tf')})`)
      reads(code, PICK(def), ...chain, `plot(${req('tf')})`)
      reads(code, PICK(def), 'chosen() =>', ...chain.map((l) => `    ${l}`), '    tf', `plot(${req('chosen()')})`)
    })
  }
  it('the last write that runs wins, whatever block it is in', () => {
    reads('M', 'on = input.bool(true)', 'tf = "D"', 'if on', '    tf := "W"', '    if timeframe.isdaily', '        tf := "M"', `plot(${req('tf')})`)
    reads('W', 'on = input.bool(true)', 'tf = "D"', 'if on', '    tf := "M"', '    tf := "W"', `plot(${req('tf')})`)
  })
  it('of two tests that both hold, the first one is taken', () => {
    reads('W', 'n = input.int(5)', 'tf = "D"', 'if n > 3', '    tf := "W"', 'else if n > 1', '    tf := "M"', `plot(${req('tf')})`)
    reads('W', 'n = input.int(5)', 'tf = switch', '    n > 3 => "W"', '    n > 1 => "M"', '    => "D"', `plot(${req('tf')})`)
  })
  it('a second name read between two writes keeps the text of that moment; a `var` one has yesterday\'s and is refused', () => {
    const lines = ['tf = "W"', 'held = tf', 'if timeframe.isdaily', '    tf := "M"', `plot(${req('held')})`, 'plot(tf == "M" ? 1 : 0)']
    reads('W', ...lines)
    expect(refusal(script('var ' + lines[0], ...lines.slice(1)))).toContain('`held`')
  })
  it('a name a block declares for itself is not the one outside', () => {
    reads('W', 'on = input.bool(true)', 'tf = "W"', 'keep = 0.0', 'if on', '    tf = "M"', '    keep := tf == "M" ? 1 : 0', `plot(${req('tf')})`, 'plot(keep)')
  })
  it('and an arm that declares the name for itself leaves the outer one as it was', () => {
    reads('W', 'on = input.bool(true)', 'tf = "D"', 'keep = 0.0', 'if on', '    tf := "W"', '    if on', '        tf = "M"', '        keep := tf == "M" ? 1 : 0', `plot(${req('tf')})`, 'plot(keep)')
  })
  it('through a second name, a choice written in the request, and a `var` nothing writes again', () => {
    reads('W', PICK('Weekly'), ...chain, 'auto = input.bool(false)', 'use = auto ? timeframe.period : tf', `plot(${req('use')})`)
    reads('W', PICK('Weekly'), 'chosen() =>', ...chain.map((l) => `    ${l}`), '    tf', 'auto = input.bool(false)',
      `plot(${req('(auto ? timeframe.period : chosen())')})`)
    reads('W', PICK('Weekly'), 'f() =>', '    pick == "Weekly" ? "W" : "D"', 'var tf = f()', `plot(${req('tf')})`)
  })
  it('put together from settled parts', () => {
    reads('W', 'n = input.int(1)', 'unit = input.string("Week", options=["Week", "Month"])', 'of(u, k) =>', '    switch u',
      '        "Week" => str.tostring(k) + "W"', '        "Month" => str.tostring(k) + "M"', '        => timeframe.period', `plot(${req('of(unit, n)')})`)
  })
  it('the timeframe of a number of seconds, and that text through `str.tostring`', () => {
    reads('W', 'mult = input.int(7)', 'tf = timeframe.from_seconds(timeframe.in_seconds() * mult)', `plot(${req('tf')})`)
    reads('W', 'tf = str.tostring(timeframe.from_seconds(math.round(timeframe.in_seconds(timeframe.period) * (timeframe.isweekly ? 4 : 7))))', `plot(${req('tf')})`)
    // (a day is `1D`: the chart's own bars)
    reads('D', 'tf = timeframe.from_seconds(timeframe.in_seconds())', `plot(${req('tf')})`)
    expect(refusal(script('tf = timeframe.from_seconds(timeframe.in_seconds() * 6)', `plot(${req('tf')})`))).toContain('`6D`')
  })
  it('a field of a settings object, written once', () => {
    const type = ['type Settings', '    string htf', 'var Settings settings = Settings.new()']
    reads('M', ...type, 'settings.htf := input.timeframe("M", "T")', `plot(${req('settings.htf')})`)
    expect(probeRuntimeProgram(script(...type, 'settings.htf := "M"', 'other = settings', 'if close > open', '    other.htf := "W"', `plot(${req('settings.htf')})`)).ok).toBe(false)
  })

  it('at the member\'s own setting, not the author\'s', () => {
    const source = script(PICK('Weekly'), ...chain, `plot(${req('tf')})`)
    const codes = (inputs) => {
      const b = buildRuntimeIr(source, { bars: CHART, inputs, pane: true, symbolAtBind: true, basePeriod: 'D', tf: 'D' })
      expect(b.ok, JSON.stringify(b.refusal)).toBe(true)
      return b.ir.requests.map((q) => q.target.code)
    }
    expect(codes({})).toEqual(['W'])
    expect(codes({ pick: 'Monthly' })).toEqual(['M'])
  })

  const stays = (why, ...lines) => {
    const msg = refusal(script(...lines))
    expect(msg).toContain(why)
    expect(msg).not.toMatch(/realtime half/)
  }
  it('⛔ a test that changes from bar to bar', () => {
    stays('the timeframe `tf` is not settled before the first bar', 'tf = "W"', 'if close > open', '    tf := "M"', `plot(${req('tf')})`)
  })
  it('⛔ written again below the request, or in a loop', () => {
    stays('`tf` is not settled', 'tf = "W"', `plot(${req('tf')})`, 'for i = 0 to (close > open ? 2 : 0)', '    tf := i > 1 ? "M" : tf', `plot(${req('tf')})`)
  })
  it('⛔ a `var` written again keeps yesterday\'s text', () => {
    stays('`tf` is not settled', 'var tf = "W"', 'if timeframe.isdaily and bar_index > 3', '    tf := "M"', `plot(${req('tf')})`)
  })
  // ⭐ ENGINE 159 — the script's own lines are run before the first bar, down to the request: the text the name holds THERE
  it('written again below the request, by a loop, or read through a function: the text it holds where the request is made', () => {
    const asks = (...lines) => probeRuntimeProgram(script(...lines)).requestTargets.map((t) => t.code)
    const below = ['if on', '    tf := "M"', 'plot(tf == "M" ? 1 : 0)']
    const open = ['on = input.bool(true)', 'tf = "W"', 'chosen() => tf']
    expect(asks(...open, `plot(${req('tf')})`, ...below)).toEqual(['W'])
    expect(asks('tf = "W"', 'for i = 0 to 2', '    tf := "M"', `plot(${req('tf')})`)).toEqual(['M'])
    expect(asks(...open, `plot(${req('chosen()')})`, ...below)).toEqual(['W'])
    expect(asks(...open, ...below, `plot(${req('chosen()')})`)).toEqual(['M'])
  })
  it('⛔ in a block that declares the name again, the outer text is not read', () => {
    stays('its timeframe `tf`', 'tf = switch', '    timeframe.isdaily => "W"', '    => "M"', 'var k = 0', 'k := close > open ? 1 : 0', 'x = 0.0', 'if barstate.islast', '    tf = k > 0 ? "D" : "M"', `    x := ${req('tf')}`, 'plot(x)')
  })
})

describe('the refusal names what stops the request', () => {
  const OFF = 'lookahead=barmerge.lookahead_off'
  const cases = [
    ['a timeframe there are no bars for', `plot(${req('"8M"')})`, '`"8M"` is a timeframe this engine has no bars for'],
    ['bars worked out from the candles', `plot(request.security(ticker.renko(syminfo.tickerid, "ATR", 14), "W", close, ${OFF}))`, 'Renko'],
    ['a count of bars', `plot(request.security(syminfo.tickerid, "D", close, ${OFF}, calc_bars_count = 100))`, '`calc_bars_count =`'],
    ['a symbol put together by the script', `plot(request.security("BINANCE" + ":" + "BTCUSDT", "D", close, ${OFF}))`, 'its symbol is put together by the script (`BINANCE:BTCUSDT`)'],
  ]
  for (const [what, line, why] of cases) {
    it(what, () => {
      const msg = refusal(script(line))
      expect(msg).toContain(why)
      expect(msg).not.toMatch(/realtime half/)
    })
  }
  it('a line of the function that does not run on the requested bars yet', () => {
    const msg = refusal(script('n = input.int(3)', 'low3(k) =>', '    e = ta.ema(low, 4)', '    float m = 0.0', '    for i = 0 to k', '        m := m + ta.ema(e, 3)', '    m', `plot(${req('"W"', 'low3(n)')})`))
    expect(msg).toMatch(/`low3` has to run on the requested bars, and a line of it does not yet: runtime:conditional-history/)
  })
})

describe('what runs on the requested bars', () => {
  it('a function whose lines end in `[a, b]`', () => {
    const out = run(script('hl() =>', '    float up = na', '    up := math.max(nz(up[1], high), high)', '    [up, up - low]',
      `[a, b] = ${req('"W"', 'hl()', 'lookahead=barmerge.lookahead_off')}`, 'plot(a)', 'plot(b)'), ['a', 'b'])
    let top = -Infinity
    for (let w = 0; w < 25; w += 1) {
      const week = CHART.slice(w * 5, w * 5 + 5)
      top = Math.max(top, ...week.map((x) => x.h))
      // (the finished week is read from its last day to the day before the next one ends)
      expect(out.a[w * 5 + 4]).toBe(top)
      expect(out.b[w * 5 + 4]).toBeCloseTo(top - Math.min(...week.map((x) => x.l)), 10)
    }
  })
  it('`barstate.isfirst` is the first requested bar', () => {
    const src = (test) => script('first() =>', '    h = 0.0', `    h := ${test} ? high : h[1]`, '    h',
      `plot(${req('"M"', 'first()', 'lookahead=barmerge.lookahead_off')})`)
    const out = run(src('barstate.isfirst')).a
    expect(out).toEqual(run(src('bar_index == 0')).a)
    const jan = Math.max(...CHART.filter((b) => b.t.startsWith('2026-01')).map((b) => b.h))
    // (the newest bar waits for its month to end)
    expect(out[out.length - 2]).toBe(jan)
    expect(out.filter((v) => v !== null && !Number.isNaN(v) && v !== jan)).toEqual([])
  })
})
