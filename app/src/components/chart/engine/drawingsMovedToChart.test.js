// ⭐⭐ (2026-12-22) A SCRIPT RUN ON THE CHART'S LAST N BARS DRAWS ON THE CANDLES IT MEASURED, EVERY KIND OF DRAWING.
//
// Such a run counts bars from its own first one; `calcBarsWindow.js::movedDrawings` puts its drawings back on the chart.
// ⚰️ It moved a label's, a line's and a box's bars and not a polyline's points: a path stood N bars' worth too far left.
// The JavaScript lane had its own copy of the same list, with the same gap; it reads this one now.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { movedDrawings, widenToChart } from './calcBarsWindow.js'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from './runtime/runtimeColumns.js'
import { runtimeObjectsOf, RUNTIME_OBJECTS_KEY } from './runtime/runtimeObjects.js'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { SCRIPT_PAGE_BARS } from './jsLane/scriptLimits.js'
import './jsLane/install.js'

const N = 60
const mk = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 3 * Math.sin(i / 4) + i * 0.05
  return { t: 1700000000 + i * 86400, o: c - 0.3, h: c + 1, l: c - 1, c, v: 1000 + i }
})
/** Every family, each bar written as "k bars back" from the last bar, so its place on the chart does not depend on the window. */
const BODY = `
plot(close)
if barstate.islast
    n = bar_index
    a = line.new(n - 9, 1.0, n - 2, 2.0)
    b = line.new(n - 8, 3.0, n - 1, 4.0)
    linefill.new(a, b, color.red)
    label.new(n - 3, 5.0, "x")
    box.new(n - 7, 6.0, n - 4, 5.0)
    polyline.new(array.from(chart.point.from_index(n - 9, 1.0), chart.point.from_index(n - 5, 4.0), chart.point.from_index(n, 2.0)))
    t = table.new(position.top_right, 1, 1)
    table.cell(t, 0, 0, "x")
`
const BY_TIME = `
plot(close)
if barstate.islast
    polyline.new(array.from(chart.point.from_time(time[9], 1.0), chart.point.from_time(time, 2.0)), xloc = xloc.bar_time)
    line.new(time[9], 1.0, time, 2.0, xloc = xloc.bar_time)
`
const doc = (body, count) => ({
  id: `rt-moved-${count || 0}`, meta: { runtimeHistory: 'listing', ...(count ? { calcBarsCount: count } : {}) },
  compute: { kind: 'runtime', fn: 'runtime:moved', objects: true, outputs: { a: 0 },
    source: `//@version=6\nindicator("w", overlay = true${count ? `, calc_bars_count = ${count}` : ''})\n${body}` },
})
const CLOSED = { tf: 'D', newestBarIsForming: false, historyFromListing: true }
const drawn = (body, count) => {
  const p = runtimeObjectsOf(computeRuntimeColumns(doc(body, count), mk(N), CLOSED))
  expect(p, 'the run draws').not.toBeNull()
  return p.live.map(({ family, props, createdBar, cells }) => ({ family, props: { ...props, line1: undefined, line2: undefined }, createdBar, cells }))
}

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers(); resetScriptColumns() })

describe('a Pine script on its last bars (calc_bars_count)', () => {
  it('⭐⭐ THE CASE: every drawing stands where the same script without the count puts it', () => {
    const all = drawn(BODY, 0), few = drawn(BODY, 20)
    expect(all.map((o) => o.family).sort()).toEqual(['box', 'label', 'line', 'line', 'linefill', 'polyline', 'table'])
    expect(few).toEqual(all)
    expect(all.find((o) => o.family === 'polyline').props.points.map((q) => q.x)).toEqual([N - 10, N - 6, N - 1])
  })
  it('a drawing placed by time is not moved', () => {
    expect(drawn(BY_TIME, 20)).toEqual(drawn(BY_TIME, 0))
  })
})

describe('a JavaScript indicator on a chart longer than one run reads', () => {
  beforeAll(async () => { await warmScriptLane() })
  const SOURCE = `indicator({ outputs: { c: { offset: 5 } }, compute(bar) {
    if (bar.isLast) { const n = bar.index;
      bar.polyline('p', [[n - 9, 1], { x: n - 5, y: 4 }, [n, 2]]); bar.line('a', n - 9, 1, n, 2); bar.line('b', n - 9, 3, n, 4);
      bar.linefill('f', 'a', 'b', {}); bar.box('b1', n - 5, 2, n, 1); bar.label('l', n - 3, 1, 'x'); }
    return { c: bar.close } } })`
  const def = { id: 'u_moved', name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_moved', rev: 1, source: SOURCE },
    outputs: [{ key: 'c' }], plots: [{ key: 'c', style: 'line' }] }
  it('⭐⭐ every drawing stands on the candles it was measured on, its path too', () => {
    const at = (n) => {
      const cols = computeFor(def, mk(n), {}, { tf: 'D', newestBarIsForming: false })
      expect(columnErrors(cols)).toEqual({})
      return Object.fromEntries(runtimeObjectsOf(cols).live.map((o) => [o.id, o]))
    }
    const last = SCRIPT_PAGE_BARS + 700 - 1
    const o = at(last + 1)
    expect(o['js:p'].props.points.map((q) => q.x)).toEqual([last - 9, last - 5, last])
    expect([o['js:a'].props.x1, o['js:a'].props.x2, o['js:b1'].props.left, o['js:b1'].props.right, o['js:l'].props.x]).toEqual([last - 9, last, last - 5, last, last - 3])
    // the part of a line shifted ahead of the newest bar is a path of the lane's own: it starts on the newest bar
    expect(o['js:ahead:c'].props.points.map((q) => q.x)).toEqual([0, 1, 2, 3, 4, 5].map((k) => last + k))
    expect(at(100)['js:p'].props.points.map((q) => q.x)).toEqual([90, 94, 99])           // CONTROL: a chart that fits is not moved
  })
})

describe('the one place', () => {
  it('leaves a missing point, the run\'s own payload and a withheld record as they are', () => {
    const points = [{ x: 1, y: 2 }, { x: NaN, y: 3 }, null]
    const run = { live: [{ id: 'p', family: 'polyline', createdBar: 4, props: { points } }] }
    expect(movedDrawings(run, 10).live[0]).toEqual({ id: 'p', family: 'polyline', createdBar: 14, props: { points: [{ x: 11, y: 2 }, { x: NaN, y: 3 }, null] } })
    expect(run.live[0].props.points).toBe(points)
    expect(points[0].x).toBe(1)                                                         // the memoised run is never written
    const cols = Object.defineProperty({ a: [1] }, RUNTIME_OBJECTS_KEY, { value: { status: 'WITHHELD', guard: 'g' }, enumerable: false })
    expect(widenToChart(cols, 3, RUNTIME_OBJECTS_KEY)[RUNTIME_OBJECTS_KEY]).toEqual({ status: 'WITHHELD', guard: 'g' })
  })
})
