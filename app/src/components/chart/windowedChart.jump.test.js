// ⚡ (2026-12-20, GO TO A DATE: 34-75 ms of every series re-set before the chart's draw) A VIEW THAT LANDS CLEAR OF THE
// WINDOW RE-PLACES IT, on the real renderer.
//
// Traced on production (rig-coverage de-trace, held and origin date jumps): the anchor frame's setVisibleLogicalRange
// reached left of the window the load had cut around the present, and the extension (ensureFrom -> extendTo) re-set
// EVERY series with every row from the date to the window's end, in the Enter's task or the scheduler task right after
// it. The anchor frame now asks the window to re-place itself (control.placeFor) before it sets the range: a frame with no
// bar inside the window gets the window a new load would cut for it. (The date box's frame asks and, since 2026-12-28, Origin
// and the presses back from it, StockChart placeWindowFor: a pan, a zoom and 3M to 5Y from the present keep extending, as
// realLwc and netChangePaint.window pin.)
//   J1 a jump years back: the library holds a few screens around the view, cut on the right too (CONTROL: the same jump
//      as an extension held everything from the date to the present)
//   J2 the same picture as a load opened at that view (range in full indices, times, x of the edge bars, prices)
//   J3 a jump forward from a dated view to the present: no cut, the newest bar in the library
//   J4 a frame that overlaps the window is not re-placed (it extends, as before: the window's end stays where it was)
//   J5 the window off (every bar): nothing is re-placed
//   J6 a range set WITHOUT the anchor frame's ask (a range button, a pan) still extends, as before
//   J7 Origin: the first bar at the centre, a few hundred rows, cut on the right; older rows then joined in front keep the view
//   J8 back from Origin: a range at the present re-places the window there (no cut); a range that overlaps it extends the end
//   J9 a range button's frame from the present holds the newest bar: the ask moves nothing
//   J10-J12 (review of build 2) back at the present after Origin, by scrollToRealTime (J10) or a pan (J11), or after a LOAD at a date
//      in the first bars (J12), and the candles set again (the same rows, then older ones joined): the newest bar stays in. J13 the
//      same with older rows joining as the first set after the way back
//   J14 a position whose view lies inside the cut keeps the cut and hands the library nothing; the view it lands on is the one a chart
//      with every row lands on. J15 one that reaches the cut, or the present, drops it, as before
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createChart, CandlestickSeries, HistogramSeries, LineSeries } from 'lightweight-charts'
import { createWindowedChart, rawOf, renderWindowRows, RENDER_WINDOW_OFF_KEY } from './windowedChart'

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
})
beforeEach(() => { localStorage.removeItem(RENDER_WINDOW_OFF_KEY) })

const N = 12000
const T = (i) => 1_500_000_000 + i * 3600
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + (i % 37), high: 104 + (i % 37) + (i % 5), low: 97 + (i % 37) - (i % 3), close: 101 + (i % 29) }))
const VOL = BARS.map((b) => ({ time: b.time, value: 1000 + (b.time % 97) }))
const MA = BARS.map((b, i) => (i < 20 ? { time: b.time } : { time: b.time, value: 101 + (i % 31) }))
const frame = () => new Promise((r) => setTimeout(r, 60))
const SPAN = 200
const DATE_TO = 3000.5                       // the date's last bar at the right edge (+0.5), as the anchor frame sets it
const AT_DATE = { from: DATE_TO - SPAN, to: DATE_TO }
/** what StockChart's applyAnchorFrame does: ask the window to re-place for the frame, then set the range */
const anchorFrame = (b, r) => { const moved = b.chart.window.placeFor(r.from, r.to); b.ts.setVisibleLogicalRange(r); return moved }

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500, timeScale: { rightOffset: 8 } }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  const ma = chart.addSeries(LineSeries, {})
  chart.window.setPrimary(candles)
  return { chart, candles, vol, ma, ts: chart.timeScale() }
}
/** a load opened at the present (`tail` 0) or at a view (`from`, `to`) */
async function open(b, view = null) {
  const from = view ? view.from : N - 1 - SPAN
  const to = view ? view.to : N - 1
  b.chart.window.setWindow(renderWindowRows(to - from, N - 1 - from), { span: to - from, tail: view ? N - 1 - Math.floor(to) : 0 })
  b.candles.setData(BARS); b.vol.setData(VOL); b.ma.setData(MA)
  b.ts.setVisibleLogicalRange({ from, to })
  await frame()
}
function picture(b) {
  const r = b.ts.getVisibleLogicalRange()
  const vr = b.ts.getVisibleRange()
  const from = Math.ceil(r.from)
  const to = Math.floor(r.to)
  return {
    range: [Math.round(r.from * 1000) / 1000, Math.round(r.to * 1000) / 1000],
    times: [vr.from, vr.to],
    xFirst: Math.round(b.ts.logicalToCoordinate(from) * 1000) / 1000,
    xLast: Math.round(b.ts.logicalToCoordinate(to) * 1000) / 1000,
    priceTop: Math.round(b.candles.coordinateToPrice(0) * 1e6) / 1e6,
    priceBottom: Math.round(b.candles.coordinateToPrice(400) * 1e6) / 1e6,
  }
}

describe('a view clear of the render window re-places it', () => {
  it('J1 a jump years back: a few screens around the view, cut on the right too; CONTROL the extension held it all', async () => {
    const b = board(); await open(b)
    expect(b.chart.window.windowStart(), 'NON-VACUITY: the present load is windowed').toBeGreaterThan(DATE_TO)
    expect(anchorFrame(b, AT_DATE), 're-placed').toBe(true)
    await frame()
    const held = rawOf(b.candles).data()
    expect(held.length, 'the library holds a few screens').toBeLessThanOrEqual(1500)
    expect(b.chart.window.windowEnd(), 'cut on the right').not.toBeNull()
    expect(b.chart.window.windowStart()).toBeLessThanOrEqual(AT_DATE.from)
    expect(b.chart.window.windowEnd()).toBeGreaterThan(AT_DATE.to)
    // every series holds the cut (no series widens the library's axis past the candles')
    for (const s of [b.vol, b.ma]) expect(rawOf(s).data().length).toBeLessThanOrEqual(1500)
    // CONTROL: the extension the facade made before (ensureFrom straight on the control) holds every row to the present
    const c = board(); await open(c)
    c.chart.window.ensureFrom(AT_DATE.from, SPAN)
    expect(rawOf(c.candles).data().length, 'CONTROL: an extension keeps the window end').toBeGreaterThan(N - 1 - AT_DATE.to)
  })

  it('J2 the same picture as a load opened at that view', async () => {
    const a = board(); await open(a, AT_DATE)
    const b = board(); await open(b)
    anchorFrame(b, AT_DATE)
    await frame()
    expect(picture(b)).toEqual(picture(a))
    expect(b.chart.window.windowStart()).toBe(a.chart.window.windowStart())
    // (the end: the load's own first view, before its range lands, can move it a reach further: compared as a cut, not a number)
    expect(b.chart.window.windowEnd()).not.toBeNull()
  })

  it('J3 a jump forward from a dated view to the present: no cut, the newest bar in the library', async () => {
    const b = board(); await open(b, AT_DATE)
    expect(b.chart.window.windowEnd(), 'NON-VACUITY: the dated view is cut').not.toBeNull()
    anchorFrame(b, { from: N - 1 - SPAN, to: N - 1 })
    await frame()
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(rawOf(b.candles).data().at(-1).time).toBe(T(N - 1))
    expect(rawOf(b.candles).data().length).toBeLessThanOrEqual(1500)
    const a = board(); await open(a)
    expect(picture(b)).toEqual(picture(a))
  })

  it('J4 a view that overlaps the window still extends: the end stays', async () => {
    const b = board(); await open(b, AT_DATE)
    const we = b.chart.window.windowEnd()
    const ws = b.chart.window.windowStart()
    // a wider frame to the left that still shows the date's bars
    expect(anchorFrame(b, { from: ws - 900, to: AT_DATE.to })).toBe(false)
    await frame()
    expect(b.chart.window.windowStart(), 'NON-VACUITY: the window moved').toBeLessThan(ws)
    expect(b.chart.window.windowEnd(), 'an extension: the end where it was').toBe(we)
  })

  it('J5 the window off (every bar): nothing is re-placed', async () => {
    const b = board(); await open(b)
    b.chart.window.setWindow(null)
    await frame()
    expect(anchorFrame(b, AT_DATE)).toBe(false)
    await frame()
    expect(b.chart.window.windowStart()).toBe(0)
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(rawOf(b.candles).data().length).toBe(N)
  })

  const ORIGIN = { from: -SPAN / 2, to: SPAN / 2 }
  const view = (b) => { const r = b.ts.getVisibleLogicalRange(); return [Math.round(r.from), Math.round(r.to)] }
  it('J7 Origin: a few hundred rows from the first bar, every value the app\'s own; older rows joined in front keep the view', async () => {
    const b = board(); await open(b)
    expect(b.chart.window.windowStart(), 'NON-VACUITY: windowed').toBeGreaterThan(ORIGIN.to)
    expect(anchorFrame(b, ORIGIN)).toBe(true)
    // the chart's own re-set in the same pass keeps the window (it re-set every row before: realLwc, the press that brings the first bar in)
    b.candles.setData(BARS); b.vol.setData(VOL); b.ma.setData(MA)
    await frame()
    expect(view(b)).toEqual([ORIGIN.from, ORIGIN.to])
    for (const [s, rows] of [[b.candles, BARS], [b.vol, VOL], [b.ma, MA]]) {
      const h = rawOf(s).data()
      expect(h.length).toBeLessThanOrEqual(1000)
      expect(h.length).toBeGreaterThanOrEqual(200)
      // (the library lists no whitespace: the average's first 20 slots)
      expect(h).toEqual(rows.filter((r) => r.open !== undefined || r.value !== undefined).slice(0, h.length))
    }
    const older = Array.from({ length: 2500 }, (_, i) => ({ time: T(i - 2500), open: 100, high: 103, low: 98, close: 101 }))
    b.candles.setData([...older, ...BARS]); b.vol.setData([...older.map((x) => ({ time: x.time, value: 5 })), ...VOL]); b.ma.setData([...older.map((x) => ({ time: x.time, value: 101 })), ...MA])
    await frame()
    expect(view(b), 'the same bars, at their new indices').toEqual([ORIGIN.from + 2500, ORIGIN.to + 2500])
    expect(b.candles.dataByIndex(2500).time).toBe(T(0))
    expect(b.chart.window.windowEnd(), 'still cut').not.toBeNull()
  })

  it('J8 back from Origin: the present re-places the window there, no cut; a view that overlaps it extends the end', async () => {
    const b = board(); await open(b)
    anchorFrame(b, ORIGIN); await frame()
    const we = b.chart.window.windowEnd()
    expect(anchorFrame(b, { from: we - 50, to: we + 150 }), 'overlaps: extended').toBe(false)
    await frame()
    expect(b.chart.window.windowStart()).toBe(0)
    expect(b.chart.window.windowEnd()).toBeGreaterThan(we)
    expect(anchorFrame(b, { from: N - 1 - SPAN, to: N - 1 })).toBe(true)
    await frame()
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(rawOf(b.candles).data().length).toBeLessThanOrEqual(1500)
    const a = board(); await open(a)
    expect(picture(b)).toEqual(picture(a))
  })

  it('J9 a range button from the present: the ask moves nothing, the range extends as before', async () => {
    const b = board(); await open(b)
    const wide = { from: N - 1 - 6000, to: N + 20 }
    expect(anchorFrame(b, wide)).toBe(false)
    await frame()
    const c = board(); await open(c)
    c.ts.setVisibleLogicalRange(wide)
    await frame()
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(b.chart.window.windowStart()).toBe(c.chart.window.windowStart())
    expect(rawOf(b.candles).data().length).toBe(rawOf(c.candles).data().length)
  })

  // ⛔ (2026-12-28, review of build 2) the window moved to bar 0 named no start. The way back took its cut away, the next setData of the
  // candles read "no window yet", and the library was cut back to the first bars: 500 rows of 12,000, the view at the present.
  const setAll = (b, rows, vol = VOL, ma = MA) => { b.candles.setData(rows); b.vol.setData(vol); b.ma.setData(ma) }
  const OLDER = Array.from({ length: 2500 }, (_, i) => ({ time: T(i - 2500), open: 100, high: 103, low: 98, close: 101 }))
  const again = async (b, name) => {
    const seen = b.ts.getVisibleRange()
    expect(seen.to, `${name}: NON-VACUITY: back at the present`).toBe(T(N - 1))
    setAll(b, BARS.map((x) => ({ ...x })), VOL.map((x) => ({ ...x })), MA.map((x) => ({ ...x })))   // (a settings change: the same rows, new objects)
    await frame()
    expect(rawOf(b.candles).data().at(-1).time, `${name}: set again, the newest bar`).toBe(T(N - 1))
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(b.ts.getVisibleRange(), `${name}: the view`).toEqual(seen)
    setAll(b, [...OLDER, ...BARS], [...OLDER.map((x) => ({ time: x.time, value: 5 })), ...VOL], [...OLDER.map((x) => ({ time: x.time, value: 101 })), ...MA])
    await frame()
    for (const s of [b.candles, b.vol, b.ma]) expect(rawOf(s).data().at(-1).time, `${name}: older rows joined, the newest bar`).toBe(T(N - 1))
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(b.ts.getVisibleRange(), `${name}: the view, older rows joined`).toEqual(seen)
    expect(b.candles.dataByIndex(N - 1 + 2500).time).toBe(T(N - 1))
  }
  // (the library's 400 ms return is drawn in too few frames here to arrive, and never sets its last step: the end of it is set on the
  // library itself, no word to the facade, which dropped the cut when it was asked)
  const back = async (b) => { b.ts.scrollToRealTime(); await new Promise((r) => setTimeout(r, 600)); b.chart.window.raw.timeScale().scrollToPosition(8, false); await frame() }
  it('J10 Origin, back by scrollToRealTime, the candles set again: the newest bar stays in the library', async () => {
    const b = board(); await open(b)
    anchorFrame(b, ORIGIN); await frame()
    await back(b)
    await again(b, 'the arrow')
  }, 30_000)
  it('J11 Origin, back by a pan, the candles set again: the newest bar stays in the library', async () => {
    const b = board(); await open(b)
    anchorFrame(b, ORIGIN); await frame()
    const raw = b.chart.window.raw.timeScale()   // (what a drag moves: the library's own range, no ask of the facade)
    for (let k = 0; k < 60 && b.chart.window.windowEnd() != null; k++) {
      const r = raw.getVisibleLogicalRange(), d = Math.min(400, N + 5 - r.to)
      raw.setVisibleLogicalRange({ from: r.from + d, to: r.to + d }); await frame()
    }
    raw.setVisibleLogicalRange({ from: N - SPAN, to: N + 5 }); await frame()
    await again(b, 'a pan')
  }, 30_000)
  for (const [name, start] of [['Origin', async (b) => { await open(b); anchorFrame(b, ORIGIN); await frame() }], ['a load at a date in the first bars', (b) => open(b, { from: -20, to: SPAN - 20 })]]) {
    it(`J13 ${name}, back at the present, then older rows join: the newest bar stays in the library`, async () => {
      const b = board(); await start(b)
      await back(b)
      const seen = b.ts.getVisibleRange()
      expect(seen.to, 'NON-VACUITY: back at the present').toBe(T(N - 1))
      setAll(b, [...OLDER, ...BARS], [...OLDER.map((x) => ({ time: x.time, value: 5 })), ...VOL], [...OLDER.map((x) => ({ time: x.time, value: 101 })), ...MA])
      await frame()
      for (const s of [b.candles, b.vol, b.ma]) expect(rawOf(s).data().at(-1).time, 'the newest bar').toBe(T(N - 1))
      expect(b.ts.getVisibleRange(), 'the view').toEqual(seen)
      // (a moved window names its start: the rows that join stay the app's, and the library is not handed its 12,000 again)
      if (name === 'Origin') expect(rawOf(b.candles).data()[0].time, 'the window was placed afresh').toBe(T(0))
    }, 30_000)
  }
  it('J12 a load opened at a date in the first bars, back by scrollToRealTime, the candles set again: the same', async () => {
    const b = board(); await open(b, { from: -20, to: SPAN - 20 })
    expect(b.chart.window.windowStart(), 'NON-VACUITY: it starts at the first bar').toBe(0)
    expect(b.chart.window.windowEnd(), 'NON-VACUITY: cut on the right').not.toBeNull()
    await back(b)
    await again(b, 'a dated load')
  }, 30_000)

  // (the same chart with the window off holds every row: where a position lands there is where it must land here)
  const whole = async (r) => {
    localStorage.setItem(RENDER_WINDOW_OFF_KEY, '1')
    try { const a = board(); await open(a); a.ts.setVisibleLogicalRange(r); await frame(); return a } finally { localStorage.removeItem(RENDER_WINDOW_OFF_KEY) }
  }
  const range = (b) => { const r = b.ts.getVisibleLogicalRange(); return [Math.round(r.from * 100) / 100, Math.round(r.to * 100) / 100] }
  for (const [name, at] of [['Origin', ORIGIN], ['a date', AT_DATE]]) {
    it(`J14 ${name}: a position inside the cut keeps the cut, hands nothing, and lands where the whole chart lands`, async () => {
      const a = await whole(at)
      const b = board(); await open(b); anchorFrame(b, at); await frame()
      const end = b.chart.window.windowEnd()
      expect(end, 'NON-VACUITY: cut on the right').not.toBeNull()
      expect(b.ts.scrollPosition(), 'NON-VACUITY: the same place').toBeCloseTo(a.ts.scrollPosition(), 3)
      const held = rawOf(b.candles).data()
      for (const move of [0, 40, -25]) {
        a.ts.scrollToPosition(a.ts.scrollPosition() + move, false); b.ts.scrollToPosition(b.ts.scrollPosition() + move, false)
        await frame()
        expect(range(b), `moved by ${move}`).toEqual(range(a))
        expect(b.chart.window.windowEnd(), `moved by ${move}: the cut`).toBe(end)
      }
      expect(rawOf(b.candles).data().length, 'rows were handed for it').toBe(held.length)
      // older rows join and the view is put back by its position, as the chart does it: still nothing handed
      // (not with the first bar at the centre: there the rows that join belong into the blank half)
      if (at === ORIGIN) return
      const pos = b.ts.scrollPosition(), seen = b.ts.getVisibleRange()
      setAll(b, [...OLDER, ...BARS], [...OLDER.map((x) => ({ time: x.time, value: 5 })), ...VOL], [...OLDER.map((x) => ({ time: x.time, value: 101 })), ...MA])
      b.ts.scrollToPosition(pos, false)
      expect(b.ts.getVisibleRange(), 'the view between the join and the draw').toEqual(seen)
      await frame()
      expect(b.ts.getVisibleRange(), 'the view after the draw').toEqual(seen)
      expect(rawOf(b.candles).data().length, 'the join handed rows').toBeLessThanOrEqual(1500)
    }, 30_000)
  }
  it('J15 a position that reaches the cut, or the present, drops it as before', async () => {
    for (const to of ['the cut', 'the present']) {
      const b = board(); await open(b); anchorFrame(b, AT_DATE); await frame()
      const end = b.chart.window.windowEnd()
      const pos = to === 'the cut' ? end - 2 - (N - 1) : 4
      b.ts.scrollToPosition(pos, false); await frame()
      expect(b.chart.window.windowEnd(), to).toBeNull()
      expect(range(b)[1], to).toBeCloseTo(N - 1 + pos, 1)
      expect(rawOf(b.candles).data().at(-1).time, `${to}: the newest bar`).toBe(T(N - 1))
    }
  }, 30_000)

  it('J6 a range set without the anchor frame\'s ask still extends: the window end stays', async () => {
    const b = board(); await open(b)
    b.ts.setVisibleLogicalRange(AT_DATE)
    await frame()
    expect(b.chart.window.windowStart()).toBeLessThanOrEqual(AT_DATE.from)
    expect(b.chart.window.windowEnd(), 'an extension: no right cut').toBeNull()
    expect(rawOf(b.candles).data().length).toBeGreaterThan(N - 1 - AT_DATE.to)
  })
})
