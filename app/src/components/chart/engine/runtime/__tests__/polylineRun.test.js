// app/src/components/chart/engine/runtime/__tests__/polylineRun.test.js
//
// ─── ⭐⭐ ENGINE 102 — THE RUN DRAWS A POLYLINE ──────────────────────────────────────────────────
//
// `polyline` is a family of the run's object store (`objectStore.js::RUN_FAMILIES`): `polyline.new(points,
// curved, closed, xloc, line_color, fill_color, line_style, line_width, force_overlay)` copies the
// `array<chart.point>` it is handed (a later write to the script's array does not move it), `polyline.delete`
// takes it away, `polyline.all` lists the live ones, and `max_polylines_count` collects the oldest (C7). Its
// points' x is each point's `index` on `xloc.bar_index` and its `time` on `xloc.bar_time`. The render state
// (`objectRenderState.js`) places every point or drops the whole shape, and the painter (`objectCanvas.js`)
// draws straight segments, a Catmull-Rom curve for `curved`, and fills a `closed` one.
//
// ⭐ MATCH: the two probes TradingView drew on AMEX:SPY 1D (tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json),
// run on the capture's own 300 bars: GAPS' two points, and ZIGZAG's 40-point path. TradingView's first zigzag
// point is a pivot LEFT of the 300 bars (its x is the off-chart timepoint), which a run that starts at the window
// cannot hold, so the run holds the other 39, equal point for point.
//
// MUTANTS (each proved red when written):
//   · `objectStore.js` `points` kind returning the raw array (not a copy) → the copy rail holds 3 points
//   · `finish()` mapping x to `time` on `xloc.bar_index`                  → x is a time, not 289 / 299
//   · `polyline.delete` a no-op (its `delete` op removed from the table)   → the deleted polyline is still live
//   · the painter's `curved` branch drawing straight lines                 → no bezierCurveTo
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { toRenderState } from '../../objectRenderState.js'
import { paintObjects } from '../../objectCanvas.js'

const N = 60
const SYN = Array.from({ length: N }, (_, i) => {
  const c = 100 + i
  return { t: 1700000000 + i * 3600, o: c, h: c + 1, l: c - 1, c, v: 1000 }
})

function run(src, { bars = SYN, version = 6, decl = '', tf = '60' } = {}) {
  const built = buildRuntimeIr(`//@version=${version}\nindicator("t", overlay = true${decl})\n${src}`,
    { bars, inputs: {}, objectsInRun: true, tf, basePeriod: tf })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard} — ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  return res.objects.finish()
}
const polys = (fin) => fin.live.filter((o) => o.family === 'polyline')

describe('polyline — the run makes, copies, deletes and collects', () => {
  it('polyline.new reads every argument in Pine\'s order, by position and by name', () => {
    const fin = run('if barstate.islast\n'
      + '    pts = array.from(chart.point.from_index(1, 2.0), chart.point.from_index(3, 4.0), chart.point.from_index(5, 1.0))\n'
      + '    polyline.new(pts, true, true, xloc.bar_index, color.red, color.green, line.style_dashed, 3)\n'
      + '    polyline.new(pts, line_width = 2, closed = true)\n')
    const [a, b] = polys(fin)
    expect(a.props).toMatchObject({ curved: true, closed: true, xloc: 'bar_index', line_style: 'dashed', line_width: 3 })
    expect(a.props.points).toEqual([{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 1 }])
    expect(a.props.line_color).toMatch(/^#F23645/i)
    expect(b.props).toMatchObject({ closed: true, line_width: 2 })
    expect(b.props.curved).toBeUndefined()
  })

  it('the points are COPIED when it is made: a later push or field write does not move it', () => {
    const fin = run('var pts = array.new<chart.point>()\n'
      + 'var polyline pl = na\n'
      + 'if bar_index == 10\n'
      + '    pts.push(chart.point.from_index(1, 1.0))\n'
      + '    pts.push(chart.point.from_index(2, 2.0))\n'
      + '    pl := polyline.new(pts)\n'
      + 'if bar_index == 11\n'
      + '    pts.push(chart.point.from_index(3, 3.0))\n'
      + '    p0 = pts.get(0)\n'
      + '    p0.price := 9.0\n')
    expect(polys(fin).map((o) => o.props.points)).toEqual([[{ x: 1, y: 1 }, { x: 2, y: 2 }]])
  })

  it('polyline.delete takes it away; the one kept survives; polyline.all lists the live set', () => {
    const fin = run('var polyline keep = na\n'
      + 'pts = array.from(chart.point.from_index(bar_index, low), chart.point.now(high))\n'
      + 'if bar_index == 5\n    keep := polyline.new(pts)\n'
      + 'p = polyline.new(pts)\n'
      + 'polyline.delete(p[1])\n'
      + 'if barstate.islast\n'
      + '    label.new(bar_index, close, str.tostring(array.size(polyline.all)))\n')
    const live = polys(fin)
    expect(live.map((o) => o.createdBar)).toEqual([5, 59])
    expect(fin.live.find((o) => o.family === 'label').props.text).toBe('2')
  })

  it('max_polylines_count collects the oldest past cap + 5 (C7), as the other families', () => {
    const fin = run('polyline.new(array.from(chart.point.from_index(bar_index, low), chart.point.now(high)))\n',
      { decl: ', max_polylines_count = 5' })
    expect(polys(fin).length).toBeLessThanOrEqual(10)
    expect(polys(fin).length).toBeGreaterThanOrEqual(5)
    expect(polys(fin).at(-1).createdBar).toBe(59)
  })

  it('xloc.bar_time: a point\'s x is its time', () => {
    const fin = run('if barstate.islast\n'
      + '    polyline.new(array.from(chart.point.from_time(time[1], 1.0), chart.point.from_time(time, 2.0)), xloc = xloc.bar_time)\n')
    expect(polys(fin)[0].props.points.map((p) => p.x)).toEqual([SYN[58].t * 1000, SYN[59].t * 1000])
  })

  it('an array that does not hold chart.point stops the run by name', () => {
    expect(() => run('if barstate.islast\n    polyline.new(array.from(1.0, 2.0))\n')).toThrow()
  })
})

describe('polyline — the render state and the painter', () => {
  const fin = run('if barstate.islast\n'
    + '    pts = array.from(chart.point.from_index(1, 2.0), chart.point.from_index(3, 4.0), chart.point.from_index(5, 1.0))\n'
    + '    polyline.new(pts, closed = true, fill_color = color.red)\n'
    + '    polyline.new(pts, curved = true)\n'
    + '    polyline.new(array.from(chart.point.from_index(1, 2.0), chart.point.from_index(2, na)))\n')
  const state = toRenderState(fin.live, { bars: SYN, tf: '60', pineVersion: 6 })
  it('places every point, Pine\'s defaults filled in; an na point drops the whole shape', () => {
    expect(state.polylines).toHaveLength(2)
    expect(state.dropped.polyline).toBe(1)
    expect(state.unplaced.polyline).toBe(0)
    const [closed, curved] = state.polylines
    expect(closed.points.map((p) => [p.x, p.y, p.bx])).toEqual([[SYN[1].t, 2, 1], [SYN[3].t, 4, 3], [SYN[5].t, 1, 5]])
    expect(closed).toMatchObject({ closed: true, curved: false, line_style: 'solid', line_width: 1, line_color: '#2962FF' })
    expect(curved).toMatchObject({ closed: false, curved: true })
    expect(state.counts.polyline).toBe(2)
  })
  it('the painter: a closed shape is closed and filled, a curved one is Béziers, a straight one is lines', () => {
    const calls = []
    const ctx = new Proxy({}, {
      get: (t, k) => (k in t ? t[k] : (...a) => calls.push([k, ...a])),
      set: (t, k, v) => { calls.push(['set', k, v]); return true },
    })
    const out = paintObjects(ctx, state, {
      timeToX: (t) => (t - SYN[0].t) / 3600 * 10, priceToY: (p) => 500 - p, width: 1000, height: 600,
    })
    expect(out.drawn.polyline).toBe(2)
    const names = calls.map((c) => c[0])
    expect(names.filter((n) => n === 'closePath')).toHaveLength(1)
    expect(names.filter((n) => n === 'fill')).toHaveLength(1)
    expect(names.filter((n) => n === 'bezierCurveTo')).toHaveLength(2)
    expect(calls.filter((c) => c[0] === 'lineTo').map((c) => c.slice(1))).toEqual([[30, 496], [50, 499], [10, 498]])
  })
})

describe('polyline — MATCH: TradingView\'s two probes on their own bars', () => {
  const W = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../../../tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json'), 'utf8'))
  const bars = W.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const src = (id) => fs.readFileSync(path.resolve(__dirname, '../../../../../../../', W.scripts[id].source), 'utf8')
    .replace(/^\/\/@version=\d+\r?\nindicator\([^\n]*\)\r?\n/, '')
  const vendorOf = (id) => {
    const s = W.scripts[id]
    return s.polylines[0].points.map((p) => ({ x: s.xIndex[p.x], y: p.y }))
  }
  it('GAPS: one polyline, its two points, straight and open, width 1', () => {
    const fin = run(src('vw-polyline-gaps-probe'), { bars, version: 5, tf: 'D' })
    const [pl] = polys(fin)
    expect(polys(fin)).toHaveLength(1)
    expect(pl.props.points).toEqual(vendorOf('vw-polyline-gaps-probe'))
    const v = W.scripts['vw-polyline-gaps-probe'].polylines[0]
    expect([!!pl.props.curved, !!pl.props.closed, pl.props.line_width ?? 1]).toEqual([v.crv, v.cls, v.w])
  })
  it('ZIGZAG: the 39 points inside the window equal TradingView\'s, point for point; the 40th is left of it', () => {
    const fin = run(src('vw-zigzag-polyline'), { bars, version: 5, tf: 'D', decl: ', max_polylines_count=10' })
    const [pl] = polys(fin)
    const vendor = vendorOf('vw-zigzag-polyline')
    expect(vendor[0].x).toBe(-2000000)
    expect(pl.props.points).toEqual(vendor.slice(1))
    expect(pl.props.line_width).toBe(W.scripts['vw-zigzag-polyline'].polylines[0].w)
  })
})

describe('a width that is missing, 0 or below it (hist-check-248, NYSE:RDDT 1D, 2026-12-23)', () => {
  const cap = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness/hist-check-248-rddt-1d-2026-12-23.json'), 'utf8'))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
  const fin = run(cap.source.text.split(/\r?\n/).slice(2).filter((l) => !l.startsWith('plot(')).join('\n'), { bars, tf: 'D', decl: ', max_lines_count = 100, max_boxes_count = 100, max_polylines_count = 20' })
  const widths = (family, prop) => fin.live.filter((o) => o.family === family).map((o) => o.props[prop])
  const read = cap.objects.records
  it('is held as TradingView holds it: a missing width is 0', () => {
    expect(widths('line', 'width')).toEqual(read.lines.map((l) => l.w))
    expect(widths('box', 'border_width')).toEqual(read.boxes.map((b) => b.w))
    expect(widths('polyline', 'line_width')).toEqual(read.polylines.map((q) => q.w))
    expect([...widths('table', 'frame_width'), ...widths('table', 'border_width')]).toEqual([read.tables[0].frmw, read.tables[0].brdw])
    expect(read.lines.map((l) => l.w)).toEqual([0, 0, 1, 3, 0, 0, -2])
  })
  it('a line and a polyline are still drawn, thin; a box has an edge only where its width is above 0', () => {
    const state = toRenderState(fin.live, { bars, tf: 'D', pineVersion: 6 })
    const strokes = []
    let at = {}
    const ctx = new Proxy({}, {
      get: (t, k) => (k in t ? t[k] : (...a) => {
        if (k === 'stroke' || k === 'strokeRect') strokes.push([at.strokeStyle, at.lineWidth])
        return k === 'measureText' ? { width: 10 } : a.length * 0
      }),
      set: (t, k, v) => { at = { ...at, [k]: v }; return true },
    })
    paintObjects(ctx, state, { timeToX: (s) => (s - bars[0].t) / 86400, priceToY: (q) => 500 - q, width: 2000, height: 600 })
    const of = (hex) => strokes.filter(([c]) => String(c).toUpperCase().startsWith(hex)).map(([, w]) => w)
    expect(of(state.lines[0].color.toUpperCase())).toEqual([1, 1, 1, 3, 1, 1, 1])
    expect(of(state.polylines[0].line_color.toUpperCase())).toEqual([1, 1, 1])
    expect(of(state.boxes[0].border_color.toUpperCase())).toEqual([1])
  })
})
