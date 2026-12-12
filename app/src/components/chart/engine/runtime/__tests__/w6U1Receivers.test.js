// app/src/components/chart/engine/runtime/__tests__/w6U1Receivers.test.js
//
// ⭐⭐ W6-U1 CAPTURED (#4836: `vw-w6-receivers-{get-float,get-int,pick-int}-spy-1d-2026-12-11`):
//   U03  a script's `method get(array<float> a, int i)` beats the built-in `array.get` on an `array<float>`;
//   U04  …and on an `array<int>` receiver (the user method, 99);
//   U08  `pick(array<float>)` beside `pick(array<string>)`, called on an `array<int>`, runs the `array<float>` one.
// The rule served: where the receiver's type is KNOWN and the script's declaration fits it, the script's method runs;
// a method declared on an `array<float>` takes an `array<int>` receiver. ⛔ Where the declaration does NOT fit the
// receiver, the built-in runs (Pine's own shadowing rule, typed), and a receiver of unknown type keeps its refusal.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 4
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102 + i, l: 98, c: 100 + i, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const GET = 'method get(array<float> a, int i) =>\n    array.size(a) * 0 + 99.0\n'
const out0 = (body) => {
  const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${body}`, { bars: BARS, inputs: {} })
  expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
  const p = lowerIrProgram(b.ir)
  return Array.from(execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0])
}
const all = (v) => Array(N).fill(v)

describe('W6-U1 — a script method beside a built-in member, and an int receiver', () => {
  it('U03: the user `get` on a typed array<float> (a fresh array, not a slot)', () => {
    expect(out0(`${GET}f() => array.from(1.0, 2.0)\nplot(f().get(0))\n`)).toEqual(all(99))
  })
  it('U04: the user `get` on an array<int> receiver', () => {
    expect(out0(`${GET}ai = array.from(1, 2)\nplot(ai.get(0))\n`)).toEqual(all(99))
  })
  it('U08: `pick(array<float>)` beside `pick(array<string>)`, on a typed array<int>, runs the array<float> one', () => {
    const PICK = 'method pick(array<float> a) => array.size(a) * 0 + 1.0\nmethod pick(array<string> a) => array.size(a) * 0 + 2.0\n'
    expect(out0(`${PICK}array<int> ai = array.from(1, 2)\nplot(ai.pick())\n`)).toEqual(all(1))
  })
  it('🔴 CONTROL: an array<string> receiver is not the user method\'s: the built-in `get` runs', () => {
    expect(out0(`${GET}as = array.from("abc")\nplot(str.length(as.get(0)))\n`)).toEqual(all(3))
  })
})
