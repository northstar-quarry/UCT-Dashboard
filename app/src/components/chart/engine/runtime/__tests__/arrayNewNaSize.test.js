// app/src/components/chart/engine/runtime/__tests__/arrayNewNaSize.test.js
//
// ─── ⭐ `array.new<T>(na)` IS AN EMPTY ARRAY: WITNESSED ─────────────────────────────
//
// `candlestick-patterns-on-backtest-rddt-1d-2026-11-15` is TradingView running a corpus
// script that builds a `var` string array with `array.new<string>(na)` and then pushes one
// label per enabled row, the first unconditionally. The captured table draws exactly the
// pushed labels from column 0 on: no leading `na` cell, so the array TradingView built
// from an `na` size held NO element (a size of `na` reads as 0). The runtime refused it by
// name ("a size is a whole number of elements, got NaN"); it now answers the same.
// ⛔ What stays refused: an `na` size WITH an initial value (not in the capture), a negative or
// fractional size, and `matrix.new` with an `na`
// row / column count (W6-M1; this capture does not settle the count it reads as).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const REPO = path.resolve(process.cwd(), '..')
const CAP = JSON.parse(fs.readFileSync(path.join(REPO,
  'tests/fixtures/vendor/harness/candlestick-patterns-on-backtest-rddt-1d-2026-11-15.json'), 'utf8'))

const BARS = Array.from({ length: 5 }, (_, i) => ({ t: 1e12 + i * 864e5, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 }))

function run(src) {
  const built = buildRuntimeIr(src, { bars: BARS, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard} — ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  const { outputs } = execute(program, { bars: BARS.length, series, columns: program.columns, confirmed: true })
  return outputs.map((o) => Array.from(o, (v) => (Number.isFinite(v) ? v : null)))
}

describe('⭐ array.new<T>(na) — the capture witnesses an empty array', () => {
  it('the capture is the witness: an `na`-sized string array, pushed into, drawn from column 0', () => {
    expect(CAP.source.text).toMatch(/array\.new<string>\(na\)/)
    const cells = JSON.stringify(CAP.objects).match(/"1:\d"/g) || []
    expect(cells.length).toBeGreaterThan(0)
  })

  it('array.new<string>(na), array.new_float(na) and array.new<int>(na) start with size 0', () => {
    const out = run('//@version=5\nindicator("t")\n'
      + 'a = array.new<string>(na)\nb = array.new_float(na)\nc = array.new<int>(na)\n'
      + 'plot(array.size(a))\nplot(array.size(b))\nplot(array.size(c))\n')
    for (const o of out) expect(o).toEqual([0, 0, 0, 0, 0])
  })

  it('a var na-sized array grows by its pushes, from nothing', () => {
    const out = run('//@version=5\nindicator("t")\nvar a = array.new<string>(na)\narray.push(a, "x")\nplot(array.size(a))\n')
    expect(out[0]).toEqual([1, 2, 3, 4, 5])
  })

  it('⛔ controls: a negative or fractional size and an na matrix count stay refused by name', () => {
    expect(() => run('//@version=5\nindicator("t")\na = array.new<int>(na, 7)\nplot(array.size(a))\n')).toThrow(/has not been measured/)
    expect(() => run('//@version=5\nindicator("t")\na = array.new_float(-1)\nplot(array.size(a))\n')).toThrow(/whole number/)
    expect(() => run('//@version=5\nindicator("t")\na = array.new_float(1.5)\nplot(array.size(a))\n')).toThrow(/whole number/)
    expect(() => run('//@version=5\nindicator("t")\nm = matrix.new<float>(na, 2, na)\nplot(matrix.rows(m))\n')).toThrow(/na. row count/)
  })
})
