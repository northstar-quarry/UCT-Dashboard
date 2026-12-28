// THE TWO LIBRARY FACTS dragStartFollow.js RESTS ON, on the library members run (the patched production build,
// testing/chartLibraryBuilds.js). Pinned to lightweight-charts 5.2.0: an upgrade must re-prove both, because
//   L2 a mouse pan moves nothing on its first two pressed moves (the start is recorded, then anchored): if a version
//      follows from the first move, this module is redundant (and would double nothing: it sets an absolute offset);
//   L3 `timeScale().scrollToPosition(x, false)` is DEFERRED (an invalidation applied at the next frame, after the
//      library's own handler of the move): a version that applies it synchronously lets the library re-anchor on top
//      of it, and the follow turns into a silent no-op for the rest of the drag (measured in headless Chrome with an
//      earlier design that wrote only the first two moves: the drag ended one move short).
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { loadChartLibraryBuilds, stubCanvasForChartLibrary } from '../../testing/chartLibraryBuilds'
import { attachDragStartFollow } from './dragStartFollow'

const PINNED = '5.2.0'
let lib
beforeAll(async () => { stubCanvasForChartLibrary(900, 500); lib = (await loadChartLibraryBuilds()).patched })

function chartWithBars() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const chart = lib.createChart(host, { width: 900, height: 500 })
  const s = chart.addSeries(lib.CandlestickSeries)
  s.setData(Array.from({ length: 2000 }, (_, i) => ({ time: 1_600_000_000 + i * 300, open: 100, high: 101, low: 99, close: 100 })))
  return chart
}
// the pane's TOP canvas (the library's mouse handler is on it): the second canvas in the first row's middle cell
const paneCanvas = (chart) => chart.chartElement().querySelectorAll('tr')[0].children[1].querySelectorAll('canvas')[1]
const mouse = (target, type, x, y, buttons) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons }))

describe('dragStartFollow: the library facts it rests on', () => {
  it('L1 the pinned version (re-prove L2 and L3 before moving it)', () => {
    const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '../../../node_modules/lightweight-charts/package.json'), 'utf8'))
    expect(pkg.version).toBe(PINNED)
  })

  it('L2 a mouse pan moves nothing on its first two pressed moves; the third moves it', () => {
    const chart = chartWithBars()
    const ts = chart.timeScale()
    const at = ts.scrollPosition()
    const root = document.documentElement
    mouse(paneCanvas(chart), 'mousedown', 300, 200, 1)
    mouse(root, 'mousemove', 390, 200, 1)
    mouse(root, 'mousemove', 480, 200, 1)
    expect(ts.scrollPosition()).toBe(at)
    mouse(root, 'mousemove', 570, 200, 1)
    expect(ts.scrollPosition()).toBeLessThan(at)
    mouse(root, 'mouseup', 570, 200, 0)
    chart.remove()
  })

  it('L3 scrollToPosition is deferred: the offset is unchanged in the calling task', () => {
    const chart = chartWithBars()
    const ts = chart.timeScale()
    const at = ts.scrollPosition()
    ts.scrollToPosition(at - 20, false)
    expect(ts.scrollPosition()).toBe(at)
    chart.remove()
  })

  it('L4 with the follow on, the library chart follows from the first move and ends where the pointer says', async () => {
    const chart = chartWithBars()
    chart.chartElement().getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 })
    const off = attachDragStartFollow(chart)
    const ts = chart.timeScale()
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
    await frame()
    const at = ts.scrollPosition()
    const r = ts.getVisibleLogicalRange()
    const bs = ts.width() / (r.to - r.from + 1)
    const root = document.documentElement
    mouse(paneCanvas(chart), 'mousedown', 300, 200, 1)
    const seen = []
    for (const x of [390, 480, 570, 660]) { mouse(root, 'mousemove', x, 200, 1); await frame(); seen.push(ts.scrollPosition()) }
    mouse(root, 'mouseup', 660, 200, 0)
    await frame()
    const want = [1, 2, 3, 4].map((k) => at - (90 * k) / bs)
    seen.forEach((v, i) => expect(v).toBeCloseTo(want[i], 6))
    expect(ts.scrollPosition()).toBeCloseTo(want[3], 6)
    off()
    chart.remove()
  })
})
