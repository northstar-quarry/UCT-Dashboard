// ⭐⭐ (2026-12-24) A JAVASCRIPT INDICATOR SAYS WHEN ITS WINDOW IS LONGER THAN THE CHART.
//
// ⚰️ A 200-bar average on a chart of 120 bars has no value on any bar. In the formula lane the chart reads the formula and asks
// for older bars; a JavaScript indicator has no formula to read, so it stayed blank and nothing said why. The run counts
// the bars its own helpers ask for (`prelude.js`, `meta.reach`), and `olderBars.js` reads that.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { scriptReachOf, scriptWindowNoteOf } from './jsLane/scriptWindow.js'
import { SCRIPT_PAGE_BARS } from './jsLane/scriptLimits.js'
import { plotsWantOlderBars } from './olderBars'
import './jsLane/install.js'

const bars = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 3 * Math.sin(i / 4) + i * 0.05
  return { t: 1500000000 + i * 86400, o: c - 0.3, h: c + 1, l: c - 1, c, v: 1000 + i }
})
let made = 0
/** One script whose `compute` returns `{ v: <expr>, w: <second> }`, on `n` bars. */
const run = (expr, n = 120, second = 'bar.close') => {
  const def = { id: `js-older-${made += 1}`, outputs: [{ key: 'v' }, { key: 'w' }], plots: [{ key: 'v' }, { key: 'w' }],
    compute: { kind: 'script', source: `indicator({ name: "t", outputs: { v: { type: "line" }, w: { type: "line" } }, compute: function (bar) { return { v: ${expr}, w: ${second} }; } });` } }
  const cols = computeFor(def, bars(n), {}, { tf: 'D', sym: 'PYPL' })
  expect(columnErrors(cols)).toEqual({})
  expect(cols.w, 'NON-VACUITY: the script ran').toHaveLength(n)
  return { cols, reach: scriptReachOf(cols), wants: plotsWantOlderBars(def, cols, []) }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => { resetScriptColumns() })

describe('a JavaScript indicator whose window is longer than the chart', () => {
  it.each([
    ['an average', 'bar.ta.sma("close", 200)', 200],
    ['an average that carries on', 'bar.ta.ema("close", 150)', 150],
    ['a weighted average', 'bar.ta.wma("close", 130)', 130],
    ['a highest high', 'bar.ta.highest("high", 252)', 252],
    ['a deviation', 'bar.ta.stdev("close", 121)', 121],
    ['a strength index', 'bar.ta.rsi("close", 140)', 140],
    ['the bar 252 back', 'bar.past("close", 252)', 253],
    ['the change over 200 bars', 'bar.ta.change("close", 200)', 201],
  ])('⭐ %s asks for older bars, and says how many it takes', (_, expr, takes) => {
    const r = run(expr)
    expect(r.reach).toBe(takes)
    expect(r.wants).toBe(true)
    expect(run(expr, 400).wants, 'the same script with bars enough').toBe(false)
    expect(run(expr, 400).reach).toBe(0)
  })
  it('the longest of them is the one it names', () => { expect(run('bar.ta.sma("close", 200)', 120, 'bar.ta.ema("close", 300)').reach).toBe(300) })
  it('⛔ CONTROL: blank for another cause says nothing', () => {
    for (const expr of ['null', 'bar.close > 0 ? null : 1', 'bar.ta.sma("close", 120) > 0 ? null : 1']) {
      const r = run(expr)
      expect([r.reach, r.wants], expr).toEqual([0, false])
    }
  })
  it('⛔ CONTROL: a script that draws something else where its window is short is not blank', () => {
    const r = run('bar.ta.sma("close", 200) || bar.close')
    expect(r.reach).toBe(200)
    expect(r.wants).toBe(false)
  })
  it('⛔ CONTROL: a window that fits, late as it starts, and one that grows with every bar', () => {
    expect(run('bar.ta.sma("close", 120)').reach).toBe(0)
    expect(run('bar.ta.highest("high", bar.index + 1)').reach).toBe(0)
  })
  it('⛔ a run on the newest bars of a longer chart is short of what a run reads, not of older bars', () => {
    const r = run(`bar.ta.sma("close", ${SCRIPT_PAGE_BARS + 10})`, SCRIPT_PAGE_BARS + 100)
    expect(scriptWindowNoteOf(r.cols), 'the run says where it starts').not.toBe(null)
    expect(r.wants).toBe(false)
  })
})
