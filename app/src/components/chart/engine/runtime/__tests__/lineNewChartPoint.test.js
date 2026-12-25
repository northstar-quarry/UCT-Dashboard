// app/src/components/chart/engine/runtime/__tests__/lineNewChartPoint.test.js
//
// ⭐⭐ (2026-12-10) `line.new(first_point, second_point, xloc, extend, color, style, width, force_overlay)` — the Pine
// reference's `chart.point` overload — draws the line the coordinate overload draws over the points' fields: `index`
// (`time` under `xloc.bar_time`) and `price`. ⚰️ MEASURED (census, `triangle-pattern-breakout-indicator`): the points
// reached `x1` as records and the run stopped on its last bar ("`line.new`: `x1` takes a number"), nothing drawn.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 40
const SYN = Array.from({ length: N }, (_, i) => {
  const c = 100 + i
  return { t: 1700000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }
})
function run(src) {
  const built = buildRuntimeIr(`//@version=6\nindicator("t", overlay = true)\n${src}`,
    { bars: SYN, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
  if (!built.ok) return { refusal: built.refusal }
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(SYN.map((b) => b[k])))
  const res = execute(program, { bars: SYN.length, series, columns: program.columns, confirmed: true, barTimes: SYN.map((b) => b.t) })
  return { live: res.objects.finish().live }
}
const lines = (r) => r.live.filter((o) => o.family === 'line').map((o) => o.props)
const pick = (p) => ({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, xloc: p.xloc, width: p.width, color: p.color, extend: p.extend })

describe('line.new over two chart.points is the coordinate line', () => {
  it('index points, with named and positional styling, equal the coordinate overload line for line', () => {
    const viaPoints = run('if barstate.islast\n'
      + '    a = chart.point.from_index(bar_index - 10, low)\n'
      + '    b = chart.point.from_index(bar_index, high)\n'
      + '    line.new(a, b, width = 3, color = color.red)\n'
      + '    line.new(a, b, xloc.bar_index, extend.right, color.blue)\n')
    const viaCoords = run('if barstate.islast\n'
      + '    line.new(bar_index - 10, low, bar_index, high, width = 3, color = color.red)\n'
      + '    line.new(bar_index - 10, low, bar_index, high, xloc.bar_index, extend.right, color.blue)\n')
    expect(viaPoints.refusal, JSON.stringify(viaPoints.refusal)).toBeUndefined()
    expect(lines(viaPoints).map(pick)).toEqual(lines(viaCoords).map(pick))
    expect(lines(viaPoints)).toHaveLength(2)
    expect(lines(viaPoints)[0].x1).toBe(N - 11)
  })

  it('`first_point =` / `second_point =` by name, and `xloc.bar_time` reads the points\' `time`', () => {
    const viaPoints = run('if barstate.islast\n'
      + '    a = chart.point.from_time(time[5], close[5])\n'
      + '    b = chart.point.from_time(time, close)\n'
      + '    line.new(first_point = a, second_point = b, xloc = xloc.bar_time)\n')
    const viaCoords = run('if barstate.islast\n'
      + '    line.new(time[5], close[5], time, close, xloc = xloc.bar_time)\n')
    expect(viaPoints.refusal, JSON.stringify(viaPoints.refusal)).toBeUndefined()
    expect(lines(viaPoints).map(pick)).toEqual(lines(viaCoords).map(pick))
  })

  it('a positional first point with a named second keeps the positional tail (its `xloc`) in place', () => {
    const viaPoints = run('if barstate.islast\n'
      + '    a = chart.point.from_time(time[5], close[5])\n'
      + '    b = chart.point.from_time(time, close)\n'
      + '    line.new(a, xloc.bar_time, second_point = b, width = 2)\n')
    const viaCoords = run('if barstate.islast\n'
      + '    line.new(time[5], close[5], time, close, xloc.bar_time, width = 2)\n')
    expect(viaPoints.refusal, JSON.stringify(viaPoints.refusal)).toBeUndefined()
    expect(lines(viaPoints).map(pick)).toEqual(lines(viaCoords).map(pick))
    expect(lines(viaPoints)[0].xloc).toBe(lines(viaCoords)[0].xloc)
  })

  it('the LRC-200 shape: `var line l = na, l.delete(), l := line.new(p1, p2, xloc.bar_index, extend.right, …)`', () => {
    const r = run('p1 = chart.point.new(na, bar_index - 9, close[9])\np2 = chart.point.new(na, bar_index, close)\n'
      + 'if barstate.islast\n'
      + '    var line m = na, m.delete(), m := line.new(p1, p2, xloc.bar_index, extend.right, color.red, line.style_dashed, 1)\n')
    expect(r.refusal, JSON.stringify(r.refusal)).toBeUndefined()
    expect(lines(r).map((p) => [p.x1, p.y1, p.x2, p.y2])).toEqual([[N - 10, SYN[N - 10].c, N - 1, SYN[N - 1].c]])
  })

  it('⛔ CONTROLS refused BY NAME at build, never a stop mid-run', () => {
    // (⭐ ENGINE 145: a point made where it is given is read; ENGINE 154: one a function works out is worked out once, `hist-check-620` b1-b4)
    const made = run('if barstate.islast\n    line.new(chart.point.from_index(bar_index, low), chart.point.from_index(bar_index - 1, high))\n')
    expect(lines(made).map((p) => [p.x1, p.y1, p.x2, p.y2])).toEqual([[N - 1, SYN[N - 1].l, N - 2, SYN[N - 1].h]])
    const worked = run('f() => chart.point.from_index(bar_index, low)\nif barstate.islast\n    line.new(f(), f())\n')
    expect(lines(worked).map((p) => [p.x1, p.y1, p.x2, p.y2])).toEqual([[N - 1, SYN[N - 1].l, N - 1, SYN[N - 1].l]])
    const mixed = run('if barstate.islast\n    a = chart.point.from_index(bar_index, low)\n    line.new(a, 5)\n')
    expect(JSON.stringify(mixed.refusal)).toMatch(/`second_point` is not a `chart\.point`/)
  })

  it('CONTROL: the coordinate overload is unchanged', () => {
    const r = run('if barstate.islast\n    line.new(bar_index - 1, low, bar_index, high)\n')
    expect(lines(r).map((p) => [p.x1, p.x2])).toEqual([[N - 2, N - 1]])
  })
})
