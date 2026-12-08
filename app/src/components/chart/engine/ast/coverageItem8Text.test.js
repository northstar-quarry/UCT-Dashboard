// app/src/components/chart/engine/ast/coverageItem8Text.test.js
//
// ─── coverage C, audit item 8 (2026-12-06): served `str.*` and `timeframe.main_period` ─────────
//
// `runtime/text.js::TEXT_FNS` serves `str.tonumber`, `str.substring`, `str.pos`, `str.lower` …, but
// a subtree reading no slot was ROUTED to the columnar lane first, which refused each as
// `pine:builtin` ("names something the engine grammar does not hold") before the runtime call arm
// that serves it was reached. `pineRuntimeFrontend.js::containsServedText` now keeps those subtrees
// on this lane; `str.length` / `contains` over string LITERALS keep the columnar fold they had.
//
// MUTANTS (each must turn this file red):
//   1. route line `&& !containsServedText(node)` -> `&& true`     -> 9 rows red (sandbox, 2026-12-06)
//   2. main_period value branch `if (node.name === ...` -> `if (false` -> 1 row red
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from './pineRuntimeFrontend.js'
import { lowerIrProgram } from '../runtime/lowerIr.js'
import { execute } from '../runtime/vm.js'

const N = 6
const BARS = Array.from({ length: N }, (_, i) => ({
  t: 1700000000 + i * 86400, o: 100 + i, h: 103 + i, l: 98 + i, c: 100.25 + i, v: 1000 + i,
}))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const CTL = 'plot(close, "ctl")\n'

/** Every plot's column on the runtime lane, by output order (the control plot dropped). */
function runtimeCols(src) {
  const built = buildRuntimeIr(src + CTL, { bars: BARS, inputs: {} })
  if (!built.ok) throw new Error(`refused ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const r = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true })
  return r.outputs.slice(0, -1).map((col) => Array.from(col))
}
const first = (body, v = 6) => runtimeCols(`//@version=${v}\nindicator("t")\n${body}\n`)[0][0]

describe('served str.* reach the lane that serves them', () => {
  it.each([
    ['plot(str.tonumber("1.5"))', 1.5],
    ['plot(str.length(str.substring("abcdef", 1, 3)))', 2],
    ['plot(str.length(str.replace_all("aXa", "X", "yy")))', 4],
    ['plot(str.length(str.lower("AbC")))', 3],
    ['plot(str.length(str.trim(" a ")))', 1],
    ['plot(str.pos("abc", "b"))', 1],
  ])('%s', (body, want) => { expect(first(body)).toBe(want) })

  it('str.tonumber of text that is no number is na', () => {
    expect(first('plot(na(str.tonumber("x")) ? 1 : 0)')).toBe(1)
  })

  it('str.tonumber(str.tostring(close)) is close on every bar (a per-bar value, not a constant)', () => {
    const col = runtimeCols('//@version=6\nindicator("t")\ns = str.tostring(close)\nplot(str.tonumber(s))\n')[0]
    expect(col).toEqual(BARS.map((b) => b.c))
  })

  it('control: str.length over a literal keeps answering (the columnar fold)', () => {
    expect(first('plot(str.length("abcd"))')).toBe(4)
  })
})

describe('timeframe.main_period is the chart timeframe', () => {
  it('reads the same text timeframe.period reads on the chart', () => {
    expect(first('plot(timeframe.main_period == timeframe.period ? 1 : 0)')).toBe(1)
    expect(first('plot(str.length(timeframe.main_period))')).toBeGreaterThan(0)
  })
  it('below v6 the name is not Pine and stays refused', () => {
    expect(() => first('plot(timeframe.main_period == "D" ? 1 : 0)', 5)).toThrow(/refused/)
  })
})
