// app/src/components/chart/engine/runtime/__tests__/voidDrawingMethodEnd.test.js
//
// ⭐ (2026-12-10) A FUNCTION WHOSE LAST STATEMENT IS A VOID DRAWING CALL WRITTEN AS A METHOD (`L.set_y2(y)`,
// `al.lb.set_text(t)`) RETURNS NOTHING, exactly as the name form `line.set_y2(L, y)` already did (R1,
// `endsInOwnedDrawing`). ⚰️ MEASURED (census, `equal-highs-and-lows-with-relative`): the method form was lowered as the
// function's VALUE; the setter pushes nothing, so a call on a line of its own popped a value no one pushed — "bar 27:
// the program left -1 value(s) on the stack" — or, with work after it, a later call read the wrong slot ("Cannot read
// properties of undefined (reading 'length')"). Compiled VALUELESS now: every statement runs, and a call that READS
// the result refuses by name. `l.copy()` has a value and keeps the value path.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 40
const SYN = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))
function run(src) {
  const built = buildRuntimeIr(`//@version=6\nindicator("t", overlay = true)\n${src}`,
    { bars: SYN, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
  if (!built.ok) return { refusal: built.refusal }
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(SYN.map((b) => b[k])))
  const res = execute(program, { bars: SYN.length, series, columns: program.columns, confirmed: true, barTimes: SYN.map((b) => b.t) })
  return { plot: Array.from(res.outputs[0]), live: res.objects.finish().live }
}
const HEAD = 'var line L = line.new(bar_index, close, bar_index, close)\nvar a = array.new_float()\n'
const ok = (r) => expect(r.refusal, JSON.stringify(r.refusal)).toBeUndefined()

describe('a function ending in a void drawing method returns nothing (and leaves the stack balanced)', () => {
  it('ends in `L.set_y2(y)`: the call statement runs, the work after it reads the right values', () => {
    const r = run(HEAD + 'f(float y) =>\n    L.set_y2(y)\nf(close)\na.push(close)\nplot(a.size())\n')
    ok(r)
    expect(r.plot.slice(-3)).toEqual([38, 39, 40])
    expect(r.live.find((o) => o.family === 'line').props.y2).toBe(SYN[N - 1].c)
  })

  it('ends in an `if` whose arm ends in two setters, called under an `if` (the census shape)', () => {
    const r = run(HEAD + 'f(float y) =>\n    if y > 0\n        L.set_y2(y)\n        L.set_x2(bar_index)\nif close > 0\n    f(close)\na.push(close)\nplot(a.size())\n')
    ok(r)
    expect(r.plot.slice(-1)).toEqual([N])
    expect(r.live.find((o) => o.family === 'line').props.x2).toBe(N - 1)
  })

  it('a method on a UDT array that searches with `break`, makes a line and a label, and ends in label setters', () => {
    const src = 'type AL\n    line ln\n    label lb\n    int endTime\n    float endPrice\n'
      + 'method m(array<AL> arr, int st, float sp, int endTime, float endPrice) =>\n'
      + '    int k = -1\n    if arr.size() > 0\n        for i = 0 to arr.size() - 1\n            AL x = arr.get(i)\n'
      + '            if x.endTime == st\n                k := i\n                break\n'
      + '    if k == -1\n        AL n = AL.new()\n        n.ln := line.new(st, sp, endTime, endPrice, xloc = xloc.bar_time)\n        arr.push(n)\n        k := arr.size() - 1\n'
      + '    AL al = arr.get(k)\n    al.endTime := endTime\n    al.endPrice := endPrice\n    line.set_x2(al.ln, endTime)\n'
      + '    if na(al.lb)\n        al.lb := label.new(endTime, endPrice, "EQH", xloc = xloc.bar_time)\n'
      + '    if not na(al.lb)\n        al.lb.set_x(endTime)\n        al.lb.set_text("EQH")\n'
      + 'var store = array.new<AL>()\nif bar_index % 5 == 0 and bar_index > 5\n    store.m(time[5], high[5], time, high)\nplot(store.size())\n'
    const r = run(src)
    ok(r)
    // every call's start is the previous call's end (time[5] at the next multiple of 5), so the search MERGES:
    // one record, one line, one label, extended on each call
    expect(r.plot.slice(-1)).toEqual([1])
    expect(r.live.filter((o) => o.family === 'label')).toHaveLength(1)
    expect(r.live.filter((o) => o.family === 'line')).toHaveLength(1)
  })

  it('⛔ a call that READS the valueless result refuses by name', () => {
    const r = run(HEAD + 'f(float y) =>\n    L.set_y2(y)\nplot(f(close))\n')
    expect(r.refusal).toBeTruthy()
  })

  it('CONTROL: a body ending in `L.copy()` keeps its value (a line id), and the name form is unchanged', () => {
    const c = run(HEAD + 'f() =>\n    L.copy()\nvar line k = na\nif barstate.islast\n    k := f()\nplot(na(k) ? 0 : 1)\n')
    ok(c)
    expect(c.plot.slice(-1)).toEqual([1])
    const nf = run(HEAD + 'f(float y) =>\n    line.set_y2(L, y)\nf(close)\na.push(close)\nplot(a.size())\n')
    ok(nf)
    expect(nf.plot.slice(-1)).toEqual([N])
  })
})
