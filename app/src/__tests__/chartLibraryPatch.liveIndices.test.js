// ⭐ (2026-11-30, noon profiles of run 46466791058) A LIVE update() RE-INDEXES ONLY THE NEWEST ROW.
// The library's PlotList.setData rebuilt the series' whole time-index array on every data change, live updates included
// (scripts/chartLibraryPatch.mjs, "a live update re-indexes only the newest row, not the whole series"). Measured on the
// real production build, shipped against patched:
//   L1 the work: during N live updates on a long series, the shipped build maps the whole row array once per update per
//      series; the patched build maps it never (an allocation count: `Array.prototype.map` calls over the row array);
//   L2 the answers: after every step of a mixed sequence (ticks on the newest bar, a new bar, historical updates, a
//      setData that inserts a time point before the newest, a second series joining), everything the public API reports
//      is identical between the two builds;
//   L3 CONTROL: the comparison sees a difference when one exists.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadChartLibraryBuilds, stubCanvasForChartLibrary } from '../testing/chartLibraryBuilds'

let builds
beforeAll(async () => { stubCanvasForChartLibrary(); builds = await loadChartLibraryBuilds() }, 60_000)

const T0 = 1_790_000_000
const bar = (i, c = 100) => ({ time: T0 + i * 60, open: 100, high: Math.max(101, c), low: Math.min(99, c), close: c })

function chartOf(lib) {
  const el = document.createElement('div'); document.body.appendChild(el)
  const chart = lib.createChart(el, { width: 900, height: 500, autoSize: false })
  return { chart, c: chart.addSeries(lib.CandlestickSeries), l: chart.addSeries(lib.LineSeries), el }
}

function mapCallsDuring(minLen, fn) {
  const real = Array.prototype.map
  let n = 0
  Array.prototype.map = function (...a) { if (this.length >= minLen) n++; return real.apply(this, a) }   // eslint-disable-line no-extend-native
  try { fn() } finally { Array.prototype.map = real }   // eslint-disable-line no-extend-native
  return n
}

describe('a live update re-indexes only the newest row', () => {
  it('L1 the shipped build maps the whole series once per update; the patched build never', () => {
    const N = 5000, M = 200
    const counts = {}
    for (const which of ['shipped', 'patched']) {
      const { chart, c, l } = chartOf(builds[which])
      const rows = Array.from({ length: N }, (_, i) => bar(i))
      c.setData(rows); l.setData(rows.map((b) => ({ time: b.time, value: b.close })))
      counts[which] = mapCallsDuring(N - 10, () => {
        for (let i = 0; i < M; i++) {
          c.update(bar(N - 1, 100 + i / 100))
          l.update({ time: bar(N - 1).time, value: 100 + i / 100 })
        }
        c.update(bar(N, 101)); l.update({ time: bar(N).time, value: 101 })   // a new bar
      })
      chart.remove()
    }
    expect(counts.shipped, 'non-vacuity: the shipped build rebuilds per update').toBeGreaterThanOrEqual(2 * M)
    expect(counts.patched).toBe(0)
  })

  function snapshot(h) {
    const ts = h.chart.timeScale()
    return JSON.stringify({
      c: h.c.data(), l: h.l.data(), x: h.x ? h.x.data() : null,
      range: ts.getVisibleLogicalRange(), times: ts.getVisibleRange(),
      cLast: h.c.dataByIndex(1e9, -1), lLast: h.l.dataByIndex(1e9, -1),
      cIn: h.c.barsInLogicalRange(ts.getVisibleLogicalRange()), lIn: h.l.barsInLogicalRange(ts.getVisibleLogicalRange()),
      coord: [100, 101, 99].map((p) => h.c.priceToCoordinate(p)),
      idx: [0, 3, 40, 41, 42].map((i) => h.c.dataByIndex(i, 0)),
    })
  }

  function runSequence(lib, sabotage = false) {
    const h = chartOf(lib)
    const rows = Array.from({ length: 40 }, (_, i) => bar(i * 2))       // every other minute: room to insert
    h.c.setData(rows); h.l.setData(rows.map((b) => ({ time: b.time, value: b.close })))
    const out = [snapshot(h)]
    const steps = [
      () => h.c.update(bar(78, 102)),                                    // tick on the newest
      () => h.c.update(bar(80, 103)),                                    // a new bar
      () => h.l.update({ time: bar(80).time, value: 103 }),
      () => h.c.update(bar(78, 99.5), true),                             // historical update of a held row
      () => { h.x = h.chart.addSeries(lib.LineSeries); h.x.setData([{ time: bar(5).time, value: 1 }, { time: bar(81).time, value: 2 }]) },   // inserts time points
      () => h.c.update(bar(80, 104)),                                    // tick after the re-index
      () => h.c.update(bar(82, 105)),
      () => h.l.update({ time: bar(82).time, value: 105 }),
      () => h.c.setData(rows.slice(5)),                                  // a new array
      () => h.c.update(bar(78, 98)),
      () => h.c.update(bar(84, 97)),
    ]
    for (const s of steps) { s(); out.push(snapshot(h)) }
    if (sabotage) out[3] = out[3].replace('"close":103', '"close":0')
    h.chart.remove()
    return out
  }

  it('L2 everything the public API reports is identical, after every step', () => {
    const a = runSequence(builds.shipped)
    const b = runSequence(builds.patched)
    expect(b.length).toBe(a.length)
    b.forEach((s, i) => expect(s, `step ${i}`).toBe(a[i]))
  })

  it('L3 CONTROL: the comparison sees a difference', () => {
    const a = runSequence(builds.shipped)
    const b = runSequence(builds.patched, true)
    expect(b.some((s, i) => s !== a[i])).toBe(true)
  })
})
