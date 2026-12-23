// app/src/components/chart/engine/runtime/__tests__/drawingsWithAveragePicker.test.js
//
// ENGINE 133: a script that picks its average in a helper (`switch type` / `if type == "HMA"` over a setting) keeps its
// drawings. The average needs a series of its own (`ta.hma`, `ta.vwma`, `ta.sma(a + b, n)`), and the drawing build had
// nowhere to put one inside a chosen branch, so the lines were drawn and every label, box and table was lost.
//
// Each label's y is the average itself, one label per bar, and must equal the SAME call written directly in a plain
// plot, a route this change does not touch.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { probeRuntimeProgram } from '../runtimeColumns'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { openDoor, closeDoor, paste, walk } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const HEAD = ['//@version=6', 'indicator("x", overlay = true, max_labels_count = 500)']
const N = 90
const bars = walk(7, N)
const pine = (...lines) => [...HEAD, ...lines].join('\n')

const ARMS = {
  hma: 'ta.hma(s, 9)',
  vwma: 'ta.vwma(s, 9)',
  'sma of a sum': 'ta.sma(s + open, 9)',
  'wma of two wma': 'ta.wma(2 * ta.wma(s, 4) - ta.wma(s, 9), 3)',
}
const FORMS = {
  switch: (arm) => ['f(t, s) =>', '    switch t', "        'A' => ta.sma(s, 5)", `        'B' => ${arm}`, '        => s'],
  if: (arm) => ['f(t, s) =>', "    if t == 'A'", '        ta.sma(s, 5)', "    else if t == 'B'", `        ${arm}`, '    else', '        s'],
  'x = switch': (arm) => ['f(t, s) =>', '    x = switch t', "        'A' => ta.sma(s, 5)", `        'B' => ${arm}`, '        => s', '    x'],
  'x = if': (arm) => ['f(t, s) =>', "    x = if t == 'A'", '        ta.sma(s, 5)', "    else if t == 'B'", `        ${arm}`, '    else', '        s', '    x'],
  'the last else': (arm) => ['f(t, s) =>', "    if t == 'A'", '        ta.sma(s, 5)', '    else', `        ${arm}`],
}
/** The labels the drawing build's own run makes, by bar. */
const drawn = (src) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
  if (!built.ok) throw new Error(`drawing build refused ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const res = execute(program, { bars: N, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((x) => x[k]))),
    columns: program.columns, confirmed: true, barTimes: bars.map((x) => Date.parse(x.t)) })
  const ys = new Array(N).fill(null)
  for (const o of res.objects.finish().live) if (o.family === 'label') ys[o.createdBar] = o.props.y
  return ys
}
const same = (got, want) => {
  let compared = 0
  for (let i = 0; i < N; i += 1) {
    if (Number.isFinite(want[i])) { expect(got[i], `bar ${i}`).toBeCloseTo(want[i], 9); compared += 1 }
  }
  expect(compared).toBeGreaterThan(N - 20)
}

describe('a helper that picks its average keeps the drawings', () => {
  for (const [form, body] of Object.entries(FORMS)) {
    for (const [name, arm] of Object.entries(ARMS)) {
      it(`${form}: ${name}, from the setting's own value`, () => {
        const ys = drawn(pine("t = input.string('B', options = ['A', 'B'])", ...body(arm), 'x = f(t, close)', 'plot(x)',
          'if not na(x)', "    label.new(bar_index, x, 'v')"))
        const direct = paste(pine(`plot(${arm.replaceAll('(s', '(close')})`), { bars })
        same(ys, direct.plots[0])
      })
    }
  }

  it('two calls with different types keep their own histories', () => {
    const ys = drawn(pine(...FORMS.switch(ARMS.vwma), "a = f('B', close)", "b = f('B', high)",
      'if not na(a) and not na(b)', "    label.new(bar_index, a - b, 'v')", 'plot(a)'))
    same(ys, paste(pine('plot(ta.vwma(close, 9) - ta.vwma(high, 9))'), { bars }).plots[0])
  })

  for (const [form, body] of Object.entries(FORMS)) {
    // ⭐ ENGINE 133: each average is stepped on the bars its own branch runs, as TradingView steps a call in a block
    // (`historyPerRun.test.js`), so it is what the two averages give written in the two halves of an `if`.
    it(`${form}: a type that changes from bar to bar steps each average on its own bars`, () => {
      const text = pine(...body(ARMS.hma), "x = f(close > open ? 'A' : 'B', close)", 'if not na(x)', "    label.new(bar_index, x, 'v')")
      // (a `switch` as the function's own value is still chosen before the first bar)
      if (form === 'switch') { expect(() => drawn(text)).toThrow('cannot be chosen'); return }
      same(drawn(text), drawn(pine('float x = na', 'if close > open', '    x := ta.sma(close, 5)', 'else', '    x := ta.hma(close, 9)',
        'if not na(x)', "    label.new(bar_index, x, 'v')")))
    })
    it(`${form}: a call made on some bars only is not drawn as if it ran on all`, () => {
      const v = probeRuntimeProgram(pine(...body(ARMS.hma), 'var float x = na', 'if close > open', "    x := f('B', close)",
        "label.new(bar_index, x, 'v')"), { objectsInRun: true })
      const plain = probeRuntimeProgram(pine('g(s) =>', '    ta.hma(s, 9)', 'var float x = na', 'if close > open', '    x := g(close)',
        "label.new(bar_index, x, 'v')"), { objectsInRun: true })
      expect(!!v.ok).toBe(!!plain.ok)
    })
  }
})
