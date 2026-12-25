// app/src/components/chart/engine/runtime/__tests__/drawingCallsCountRuns.test.js
//
// ENGINE 139: WHAT A DRAWING PRINTS FROM A CALL WRITTEN WHERE THE SCRIPT DOES NOT RUN ONCE ON EVERY BAR.
//
// A `ta.*` call, a function that reads its own past, and the past of an expression count the times THEY ran. A plot already said so;
// a label's text, price or condition in the same place read the last BARS, with no word.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

const CAP = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness/hist-check-76-rddt-1d-2026-12-22.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const script = (v, lines) => [`//@version=${v}`, 'indicator("t", overlay = true, max_labels_count = 500)', ...lines].join('\n')
/** Every label the script leaves on the chart: `[bar, text]`, oldest first. */
const labels = (v, lines, bars) => {
  const r = paste(script(v, lines), { bars })
  expect(r.ok, r.reason).toBe(true)
  expect(r.def.compute.kind).toBe('runtime')
  return r.objects.live.filter((o) => o.family === 'label').map((o) => o.props.text)
}
beforeAll(openDoor)
afterAll(closeDoor)

describe('TradingView\'s own numbers (`hist-check-76`, NYSE:RDDT 1D)', () => {
  const column = (title) => {
    const at = CAP.plotValues.fields.indexOf(`plot_${CAP.study.plots.findIndex((p) => p.title === title)}`)
    const by = new Map(CAP.plotValues.rows.map((r) => [r[0], r[at]]))
    return BARS.filter((b) => b.c > b.o).map((b) => by.get(b.t)).map((x) => (Number.isFinite(x) ? x.toFixed(4) : 'NaN')).slice(-300)
  }
  it.each([['b8', '(high + 0)[1]'], ['b6', 'ta.highest(high, 3)']])('%s, printed by a label in the same `if`', (title, e) => {
    expect(labels(5, ['if close > open', `    label.new(bar_index, high, str.tostring(${e}, "0.0000"))`], BARS).slice(-300)).toEqual(column(title))
  })
})

describe('a label prints what a plot of the same call in the same place holds', () => {
  const W = walk(3, 80)
  const T = 'str.tostring(x, "0.0000")'
  /** `[version, the lines with X where the number is used]`: once the number goes to a label, once to `p`. */
  const SHAPES = {
    'an `if`': [5, ['if close > open', '    x = ta.sma(high, 3)', '    USE']],
    'the call itself in the `if`': [5, ['if close > open', '    x = ta.ema(high, 3) + (high + low)[1]', '    USE']],
    'an `else if` condition': [5, ['x = close', 'if close > open', '    x := 1', 'else if ta.crossunder(close, ta.sma(close, 3))', '    USE']],
    'an arm of `?:`': [5, ['x = close > open ? ta.sma(high, 3) : 0', 'USE']],
    'the right side of a v6 `and`': [6, ['if close > open and ta.sma(high, 3) > high[1]', '    x = high', '    USE']],
    'a function called in an `if`': [5, ['f(s) => ta.sma(s, 3)', 'if close > open', '    x = f(high)', '    USE']],
    'an arm of `switch`': [5, ['switch', '    close > open =>', '        x = ta.sma(high, 3)', '        USE', '    ta.sma(close, 4) > close =>', '        x = low', '        USE']],
  }
  it.each(Object.keys(SHAPES))('%s', (name) => {
    const [v, lines] = SHAPES[name]
    const drawn = labels(v, lines.map((l) => l.replace('USE', `label.new(bar_index, high, ${T})`)), W)
    const r = paste(script(v, ['float p = na', 'n = 0', ...lines.map((l) => l.replace(/^(\s*)USE$/, '$1p := x\n$1n := 1')), 'plot(p)', 'plot(n * close / close)']), { bars: W })
    expect(r.ok, r.reason).toBe(true)
    const want = r.plots[0].filter((_, i) => r.plots[1][i] === 1).map((x) => (Number.isFinite(x) ? x.toFixed(4) : 'NaN'))
    expect(want.length).toBeGreaterThan(8)
    expect(drawn).toEqual(want)
  })
})

describe('the fast engine keeps a drawing whose calls run on every bar, and hands the others over', () => {
  const lane = (v, lines) => {
    const r = paste(script(v, [...lines, 'plot(close)']), { bars: walk(3, 40) })
    expect(r.ok, r.reason).toBe(true)
    return r.built.runHalf ? 'handed over' : r.def.objects ? 'kept' : 'lost'
  }
  const L = (e, pad = '') => `${pad}label.new(bar_index, high, str.tostring(${e}))`
  it.each([
    ['a call above the `if`', 5, ['s = ta.sma(high, 2)', 'if close > open', L('s', '    ')]],
    ['a name\'s own past', 5, ['if close > open', L('high[1]', '    ')]],
    ['a block an input switches', 5, ['on = input.bool(true)', 'if on', L('ta.sma(high, 2)', '    ')]],
    ['an arm an input picks', 5, ['on = input.bool(true)', L('on ? ta.sma(high, 2) : 0')]],
    ['v5 `and`, which reads both sides', 5, ['if close > open and ta.sma(high, 2) > high[1]', L('low', '    ')]],
    ['v4 `iff`, which reads both values', 4, ['label.new(bar_index, high, tostring(iff(close > open, sma(high, 2), 0)))']],
  ])('kept: %s', (_n, v, lines) => { expect(lane(v, lines)).toBe('kept') })
  it.each([
    ['an `if`', 5, ['if close > open', L('ta.sma(high, 2)', '    ')]],
    ['the past of an expression', 5, ['if close > open', L('(high + low)[1]', '    ')]],
    ['a price', 5, ['if close > open', '    label.new(bar_index, ta.highest(3), "x")']],
    ['`else`', 5, ['if close > open', L('low', '    '), 'else', L('ta.sma(high, 2)', '    ')]],
    ['a condition below another', 5, ['if close > open', L('low', '    '), 'else if ta.crossunder(close, ta.sma(close, 3))', L('low', '    ')]],
    ['an arm of `?:`', 5, [L('close > open ? ta.sma(high, 2) : 0')]],
    ['an arm that is a text', 5, ['label.new(bar_index, high, close > open ? str.tostring(ta.sma(high, 2)) : "x")']],
    ['a v4 arm', 4, ['label.new(bar_index, high, tostring(close > open ? sma(high, 2) : 0))']],
    ['the right side of a v6 `and`', 6, ['if close > open and ta.sma(high, 2) > high[1]', L('low', '    ')]],
    ['that `and` after a drawing made once', 6, ['var label a = label.new(bar_index, low, str.tostring(ta.sma(high, 2)))', 'if close > open and ta.sma(high, 2) > high[1]', L('low', '    ')]],
    ['a loop', 5, ['for i = 0 to 1', L('ta.sma(high, 2)', '    ')]],
    ['an arm of `switch`', 5, ['switch', `    close > open => ${L('ta.sma(high, 2)')}`]],
  ])('handed over: %s', (_n, v, lines) => { expect(lane(v, lines)).toBe('handed over') })
})
