// app/src/components/chart/engine/runtime/__tests__/ownLineInABlock.test.js
//
// ─── A NAME IS WORKED OUT ON ITS OWN LINE, WHEREVER IT IS READ ────────────────
//
// `ma = maType == "SMA" ? ta.sma(close, 9) : ta.ema(close, 9)` at the top of a script runs on every bar. Read inside
// `if up`, it is that bar's value. ⚰️ In a script with no drawing the read stepped the average itself, on the up bars
// only, so `x := ma` was another number with nothing said; and v6's `other and ta.crossover(…)` read its crossing from
// every bar when `other` came from another symbol (`hist-check-424` on TradingView: 2 of 13 entries lost).
//
// The two builds of one script (with and without drawings) are held to one answer, and that answer to the one written
// out by hand with the average as a plain line of its own.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 240
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + 12 * Math.sin(i / 7) + 5 * Math.sin(i / 2.3) + (i % 5) - 2
  const o = c + (i % 3 === 0 ? 1.5 : -1)
  return { t: 1700000000 + i * 86400, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 + i }
})

const run = (body, objectsInRun) => {
  const built = buildRuntimeIr(`//@version=6\nindicator("t")\n${body}`, {
    bars: BARS, inputs: {}, pane: true, objectsInRun, historyFromListing: true, tf: 'D', basePeriod: 'D', newestBarIsForming: false,
    symbol: { ticker: 'RDDT', exchange: 'NYSE' }, interpretOpts: { tf: 'D', historyFromListing: true, newestBarIsForming: false },
  })
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const out = execute(program, {
    bars: N, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS, (b) => b[k])), columns: program.columns,
    confirmed: true, barTimes: BARS.map((b) => b.t), historyWindowBars: 5000, historyFromListing: true,
  })
  return Array.from(out.outputs[0], (v) => (Number.isNaN(v) ? null : Math.round(v * 1e8) / 1e8))
}

const UP = 'up = close > open\n'
const TYPE = 'maType = input.string("SMA", options = ["SMA", "EMA"])\n'
const PLAIN = 'ma = ta.sma(close, 9)\n'
const HEADS = {
  'chosen by a setting': `${TYPE}ma = maType == "SMA" ? ta.sma(close, 9) : ta.ema(close, 9)\n`,
  'scaled by a setting': `${TYPE}ma = ta.sma(close, 9) * (maType == "SMA" ? 1 : 2)\n`,
  'asked of the chart itself': 'ma = request.security(syminfo.tickerid, timeframe.period, ta.sma(close, 9))\n',
  'through another name': `${TYPE}one = maType == "SMA" ? ta.sma(close, 9) : ta.ema(close, 9)\nma = one + 0\n`,
  'in a function of its own': `${TYPE}f() =>\n    m = maType == "SMA" ? ta.sma(close, 9) : ta.ema(close, 9)\n    q = 0.0\n    if close > 0\n        q := m\n    q\nma = f()\n`,
}
const READS = {
  'in an if block': 'x = 0.0\nif up\n    x := ma\nplot(x)',
  'in an arm of ?:': 'plot(up ? ma : na)',
  'by a crossing right of `and`': 'plot(up and ta.crossover(ma, 100) ? 1 : 0)',
  'by an average in a block': 'x = 0.0\nif up\n    x := ta.sma(ma, 3)\nplot(x)',
}

describe('a value of its own line, read where the script runs on some bars', () => {
  for (const [read, body] of Object.entries(READS)) {
    const want = run(UP + PLAIN + body, true)
    it(`${read}: the plain average is the same in both builds, and says something`, () => {
      expect(run(UP + PLAIN + body, false)).toEqual(want)
      expect(new Set(want).size).toBeGreaterThan(1)
    })
    for (const [how, head] of Object.entries(HEADS)) {
      it(`${read}: ${how}`, () => {
        expect(run(UP + head + body, false), 'without drawings').toEqual(want)
        expect(run(UP + head + body, true), 'with drawings').toEqual(want)
      })
    }
  }

  it('⛔ the control: an average WRITTEN in the block counts the runs of the block, another answer', () => {
    const written = run(`${UP}x = 0.0\nif up\n    x := ta.sma(close, 9)\nplot(x)`, false)
    expect(written).not.toEqual(run(`${UP}${PLAIN}${READS['in an if block']}`, false))
  })
})

describe('v6: the right side of `and` / `or` runs only where the left lets it, whatever the left reads', () => {
  const sites = (body, objectsInRun, version = 6) => {
    const built = buildRuntimeIr(`//@version=${version}\nindicator("t")\ns = request.security("AMEX:SPY", "D", close)\n${body}`, {
      bars: BARS, inputs: {}, pane: true, objectsInRun, historyFromListing: true, tf: 'D', basePeriod: 'D', newestBarIsForming: false,
      symbol: { ticker: 'RDDT', exchange: 'NYSE' }, interpretOpts: { tf: 'D', historyFromListing: true, newestBarIsForming: false },
    })
    expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
    return built.ir.carried2.filter((c) => c.fn === 'crossOver').length
  }
  for (const op of ['and', 'or']) {
    it(`another symbol left of \`${op}\`: the crossing is a step of that line, not a column of every bar`, () => {
      expect(sites(`plot(s > 500 ${op} ta.crossover(close, 100) ? 1 : 0)`, false)).toBe(1)
      expect(sites(`plot(s > 500 ${op} ta.crossover(close, 100) ? 1 : 0)`, true)).toBe(1)
    })
  }
  it('⛔ Pine v5 evaluates both sides on every bar: a column, as before', () => {
    expect(sites('plot(s > 500 and ta.crossover(close, 100) ? 1 : 0)', false, 5)).toBe(0)
  })
})
