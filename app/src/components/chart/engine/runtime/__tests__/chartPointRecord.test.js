// app/src/components/chart/engine/runtime/__tests__/chartPointRecord.test.js
//
// ─── ⭐⭐ ENGINE 102 — `chart.point` IS A BUILT-IN RECORD THE RUN CARRIES ───────────────────────
//
// Pine's reference gives `chart.point` three fields, `time` (int), `index` (int) and `price` (float),
// and five constructors: `new(time, index, price)`, `from_index(index, price)` (time na),
// `from_time(time, price)` (index na), `now(price = close)` (this bar's time and bar_index) and
// `copy(id)`. The runtime front end registers the type when a script names it
// (`pineRuntimeFrontend.js::chartPointType`) and lowers every shorthand as `chart.point.new` with the
// fields it leaves `na` (`chartPointAsNew`, through `pineObjects.js::pointFieldsOf`, the host lane's
// own table), so a point is an ordinary record: arrays, `var`, field reads and writes, `copy`.
//
// ⭐ MATCH: the GAPS probe (`tools/visual_conformance/probes/vw-polyline-gaps-probe.pine`), whose two
// points TradingView recorded on AMEX:SPY 1D (tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json):
// `from_index(bar_index - 10, low)` and `from_index(bar_index, high)` on the last bar are (289, 725.665)
// and (299, 736.2). The same two points, read back through their fields, are what the run holds.
//
// MUTANTS (each proved red when written):
//   · `chartPointAsNew` with `index` and `time` swapped        → from_index's index reads na
//   · `chartPointType` with `price` declared before `index`    → `chart.point.new(t, i, p)` puts p in index
//   · `udtCtorOf` without the shorthand clause                  → from_index refuses `pine:builtin`
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 60
const SYN = Array.from({ length: N }, (_, i) => {
  const c = 100 + i
  return { t: 1700000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }
})

function run(src, bars = SYN, version = 6) {
  const built = buildRuntimeIr(`//@version=${version}\nindicator("t", overlay = true)\n${src}`,
    { bars, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
  if (!built.ok) return { refusal: built.refusal }
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  return { live: res.objects.finish().live }
}
const texts = (r) => r.live.filter((o) => o.family === 'label').map((o) => o.props.text)

describe('chart.point — the five constructors and the three fields', () => {
  it('from_index leaves time na; from_time leaves index na; new sets all three', () => {
    const r = run('if barstate.islast\n'
      + '    a = chart.point.from_index(bar_index - 3, 5.5)\n'
      + '    b = chart.point.from_time(time, 7.25)\n'
      + '    c = chart.point.new(123, 45, 6.5)\n'
      + '    label.new(bar_index, close, str.tostring(a.index) + "|" + (na(a.time) ? "true" : "false") + "|" + str.tostring(a.price))\n'
      + '    label.new(bar_index, close, (na(b.index) ? "true" : "false") + "|" + str.tostring(b.price))\n'
      + '    label.new(bar_index, close, str.tostring(c.time) + "|" + str.tostring(c.index) + "|" + str.tostring(c.price))\n')
    expect(r.refusal).toBeUndefined()
    expect(texts(r)).toEqual(['56|true|5.5', 'true|7.25', '123|45|6.5'])
  })

  it('now() is this bar\'s bar_index at `close`, now(p) at p; named arguments are read by name', () => {
    const r = run('if barstate.islast\n'
      + '    a = chart.point.now()\n'
      + '    b = chart.point.now(high)\n'
      + '    c = chart.point.from_index(price = 2.5, index = 7)\n'
      + '    label.new(bar_index, close, str.tostring(a.index) + "|" + str.tostring(a.price) + "|" + str.tostring(b.price) + "|" + str.tostring(c.index) + "|" + str.tostring(c.price))\n')
    expect(texts(r)).toEqual([`59|${SYN[59].c}|${SYN[59].h}|7|2.5`])
  })

  it('a point is a record: var, field writes, copy is a separate record, array<chart.point>', () => {
    const r = run('var array<chart.point> pts = array.new<chart.point>()\n'
      + 'pts.push(chart.point.from_index(bar_index, close))\n'
      + 'if pts.size() > 3\n    pts.shift()\n'
      + 'if barstate.islast\n'
      + '    p = pts.get(0)\n'
      + '    q = chart.point.copy(p)\n'
      + '    q.price := 1.0\n'
      + '    s = 0.0\n'
      + '    for x in pts\n        s += x.price\n'
      + '    label.new(bar_index, close, str.tostring(p.index) + "|" + str.tostring(p.price) + "|" + str.tostring(q.price) + "|" + str.tostring(s))\n')
    expect(texts(r)).toEqual([`57|${SYN[57].c}|1|${SYN[57].c + SYN[58].c + SYN[59].c}`])
  })

  it('a shorthand without its price is refused by name, never built with an na price', () => {
    const r = run('p = chart.point.from_index(bar_index)\nplot(p.price)\n')
    expect(r.refusal && r.refusal.guard).toBe('runtime:udt')
    expect(r.refusal.message).toMatch(/chart\.point\.from_index/)
  })

})

describe('chart.point — MATCH: the GAPS probe\'s two points on TradingView\'s bars', () => {
  const W = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../../../tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json'), 'utf8'))
  const bars = W.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const probe = W.scripts['vw-polyline-gaps-probe']
  it('from_index(bar_index - 10, low) and from_index(bar_index, high) are TradingView\'s two points', () => {
    const r = run('if barstate.islast\n'
      + '    pts = array.new<chart.point>()\n'
      + '    pts.push(chart.point.from_index(bar_index - 10, low))\n'
      + '    pts.push(chart.point.from_index(bar_index, high))\n'
      + '    for p in pts\n'
      + '        label.new(p.index, p.price, str.tostring(p.index))\n', bars, 5)
    expect(r.refusal).toBeUndefined()
    const got = r.live.filter((o) => o.family === 'label').map((o) => ({ x: o.props.x, y: o.props.y }))
    const vendor = probe.polylines[0].points.map((p) => ({ x: probe.xIndex[p.x], y: p.y }))
    expect(vendor).toEqual([{ x: 289, y: 725.665 }, { x: 299, y: 736.2 }])
    expect(got).toEqual(vendor)
  })
})
