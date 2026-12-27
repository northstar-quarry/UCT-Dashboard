// app/src/components/StockChart.viewTagsOnePaint.test.jsx
//
// ⭐⭐ FIRST PAINT IS FINAL FOR A VIEW THE APP MOVES (2026-12-26). lightweight-charts applies `setVisibleLogicalRange` in its
// NEXT frame and reports the range change from inside that frame. The axis tags (the candle's last price, the averages'
// tags, the volume tag) were keyed on that report alone, one more frame later (`onRange` -> requestAnimationFrame), so
// an Origin / go-to-date / year / range press drew its new view with the newest bar's tags still on the axis and took
// them off two frames later: every such press painted twice (and a press back to the present drew the newest bar bare,
// then added its tags).
//
// The REAL StockChart on the production path (the bar store and the render-window facade), the library replaced by one
// that behaves as the real one does on this point: a view asked for is NOT applied when asked, only in the library's
// next frame (`paint()` here), which then reports the range change. The rule: by the time that frame draws (that is,
// still inside the task that asked: the facade tells the asked view in a microtask of it), every tag already holds the value the moved view needs.
//   T1 a move that puts the newest bar off screen (Origin's shape): every tag that was on is off before the frame;
//   T2 the move back to the present: the tags are on again before the frame, as the later frames leave them;
//   T3 non-vacuity: with the facade's `onTarget` taken away the same move leaves the tags on until a later frame;
//   T4 / T5 ⛔ THE PRESS RENDERS NOTHING (2026-12-27, the cloud A/B at 1b409c76cd: a `flushSync` of the whole chart in the
//      facade's microtask sat on the press frame, slow-device date jumps <=60 ms 13% -> 8%). A press run from a TIMER (T4: no
//      event, a pending Origin, the date chain) and one run from a real input event (T5: `window.event` is the event in the
//      task's microtasks, as Chromium has it, so React gives any state set there Sync priority): every tag is final before
//      the library's frame, and NO React commit happens in the asking task (a Profiler around the chart counts them). The
//      state behind the to-present button follows after the frame (the button is placed after a paint anyway).
// Mutation-checked (the PR body): `onTarget` unsubscribed, the newest index off by the window, the candle's tag left to
// its effect alone, the state set in the asking task (plain or flushSync): each turns a case red.
import { describe, it, expect, vi, afterAll } from 'vitest'
import { Profiler } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const R = vi.hoisted(() => ({ series: [], ts: null, facade: null, noTarget: false, commits: 0 }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (def, opts) => {
    // (a tag set at creation counts: the library takes `lastValueVisible` in the series' options too)
    const rec = { type: def?.type ?? null, tag: opts && opts.lastValueVisible !== undefined ? opts.lastValueVisible : undefined, rows: [] }
    R.series.push(rec)
    const s = {
      setData: (rows) => { rec.rows = rows || [] }, update: (b) => { if (b) rec.rows = [...rec.rows.filter((x) => x.time !== b.time), b] },
      data: () => rec.rows,
      applyOptions: (o) => { if (o && o.lastValueVisible !== undefined) rec.tag = o.lastValueVisible },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({ lastValueVisible: rec.tag }),
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: (i) => rec.rows[i] ?? null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    rec.api = s
    return s
  }
  // ⭐ THE LIBRARY'S OWN TIMING: a view asked for waits for the next frame (`paint`), which applies it and reports it
  const handlers = new Set()
  const ts = {
    applied: null, pending: null,
    paint() {
      if (!ts.pending) return
      ts.applied = ts.pending; ts.pending = null
      for (const h of [...handlers]) h(ts.applied)
    },
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => { ts.pending = r ? { from: r.from, to: r.to } : null },
    getVisibleLogicalRange: () => ts.applied,
    setVisibleRange: () => {}, scrollToPosition: () => {}, scrollPosition: () => 0,
    subscribeVisibleLogicalRangeChange: (h) => { handlers.add(h) },
    unsubscribeVisibleLogicalRangeChange: (h) => { handlers.delete(h) },
    timeToCoordinate: () => 0, coordinateToTime: () => null,
    timeToIndex: (t) => { const c = R.series[0]?.rows || []; const i = c.findIndex((b) => b.time === t); return i < 0 ? null : i },
    resetTimeScale: () => {}, options: () => ({}), width: () => 600, logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
  }
  R.ts = ts
  const chart = {
    addSeries: (def, opts) => make(def, opts), addCandlestickSeries: () => make({ type: 'Candlestick' }), addHistogramSeries: () => make({ type: 'Histogram' }),
    addLineSeries: () => make({ type: 'Line' }), addAreaSeries: () => make({ type: 'Area' }), addBarSeries: () => make({ type: 'Bar' }),
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ts,
    paneSize: () => ({ width: 600, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [], setHeight: () => {}, setStretchFactor: () => {}, getStretchFactor: () => 1, paneIndex: () => 0 }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
// the render-window facade the chart speaks through (T3 takes its `onTarget` away)
vi.mock('./chart/windowedChart', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    createWindowedChart: (c, o) => {
      const f = real.createWindowedChart(c, o)
      R.facade = f
      if (R.noTarget) { try { f.window.onTarget = () => () => {} } catch { /* */ } }
      return f
    },
  }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// a Saturday: the newest bars are settled and nothing forms
const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const daily = () => {
  const out = []
  const d = new Date(Date.UTC(2024, 0, 2))
  let i = 0
  while (d.toISOString().slice(0, 10) <= '2026-11-13') {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const c = 40 + Math.sin(i / 9) * 3 + i * 0.01
      out.push({ t: d.toISOString().slice(0, 10), o: c - 0.4, h: c + 1, l: c - 1.2, c, v: 1e6 + i })
      i++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

/** every series whose last-value tag the chart set, by its last value */
const tags = () => R.series.filter((s) => s.tag !== undefined).map((s) => ({ type: s.type, on: s.tag === true }))
const onCount = () => tags().filter((t) => t.on).length

async function mount() {
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  const bars = daily()
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const m = /\/api\/bars\/([A-Z]+)\?/.exec(u)
    if (!m) return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
    const body = { ticker: m[1], tf: 'D', bars, newest_bar_is_forming: false }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
  R.series.length = 0
  const M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default }))
  // (every commit of the chart's tree, counted: T4 / T5 read that none lands inside the press)
  const tree = (settings) => (
    <Profiler id="chart" onRender={() => { R.commits++ }}>
      <M.StockChart sym="AAA" tf="D" backgroundWarm={false} volumeLastValue settingsOverride={settings} onSettingsPersist={() => {}} />
    </Profiler>
  )
  const view = render(tree({ showMaLabels: true }))
  await wait(900)
  // the library's frames: whatever the chart asked for while it loaded, applied and reported
  for (let i = 0; i < 4; i++) { act(() => { R.ts.paint() }); await wait(40) }
  const candles = R.series.find((s) => s.type === 'Candlestick') || R.series[0]
  return { n: candles.rows.length, candles, rerender: (settings) => view.rerender(tree(settings)) }
}

describe('a view the app moves is drawn once with its final axis tags', () => {
  it('T1 / T2: off screen and back, the tags are set in the asking task, before the library draws the view', async () => {
    const { n } = await mount()
    expect(n).toBeGreaterThan(500)
    const ts = R.facade.timeScale()
    // at the present: the chart's own newest view
    act(() => { ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 }) })
    act(() => { R.ts.paint() })
    await wait(60)
    const before = onCount()
    expect(before).toBeGreaterThan(0)                              // (non-vacuity: some tag is on at the present)
    // ...the candle's price tag and the volume tag among them
    expect(tags().filter((t) => t.on).map((t) => t.type)).toEqual(expect.arrayContaining(['Candlestick', 'Histogram']))
    // T1: Origin's shape, the first bar at the centre. Asked, not yet drawn: every tag already off
    ts.setVisibleLogicalRange({ from: -33.5, to: 33.5 })
    await Promise.resolve(); await Promise.resolve()               // (the asking task's microtasks only: no act, so React renders nothing yet; no frame)
    expect(R.ts.pending).not.toBe(null)                            // (the library has not drawn it yet)
    expect(onCount()).toBe(0)
    act(() => { R.ts.paint() })
    expect(onCount()).toBe(0)
    await wait(60)
    expect(onCount()).toBe(0)                                      // (and the range report agrees: nothing flips back)
    // T2: back to the present: on again before the frame
    ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 })
    await Promise.resolve(); await Promise.resolve()
    expect(R.ts.pending).not.toBe(null)
    const back = onCount()
    expect(back).toBeGreaterThan(0)
    act(() => { R.ts.paint() })
    await wait(60)
    expect(onCount()).toBe(back)                                   // (what the frames after it settle on: nothing more moves)
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)   // (a cold first transform of StockChart can take most of 30 s)

  it('T3: without the facade telling of the asked view, the same move still shows the tags when the library draws it', async () => {
    R.noTarget = true
    try {
      const { n } = await mount()
      const ts = R.facade.timeScale()
      act(() => { ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 }) })
      act(() => { R.ts.paint() })
      await wait(60)
      const before = onCount()
      expect(before).toBeGreaterThan(0)
      ts.setVisibleLogicalRange({ from: -33.5, to: 33.5 })
      act(() => { R.ts.paint() })
      expect(onCount()).toBe(before)                               // the frame that draws the moved view: tags still on (the old two paints)
      await wait(60)
      expect(onCount()).toBe(0)                                    // ...off only frames later
    } finally {
      R.noTarget = false
      cleanup()
      vi.unstubAllGlobals()
    }
  }, 90000)

  // one press of a moved view in a task of its own, run as `kind` runs it: 'timer' (no event) or 'event' (`window.event` is a
  // keydown for the whole task, its microtasks included, as Chromium has it for a real key or click; restored in the next
  // task). Returns once the asking task's microtasks have run (React's own Sync flush among them): no act, no frame.
  async function press(ts, r, kind) {
    await new Promise((res) => setTimeout(() => {
      if (kind === 'event') {
        const had = Object.getOwnPropertyDescriptor(window, 'event')
        Object.defineProperty(window, 'event', { configurable: true, get: () => ({ type: 'keydown' }) })
        setTimeout(() => { if (had) Object.defineProperty(window, 'event', had); else delete window.event }, 0)
      } else {
        expect(window.event).toBe(undefined)
      }
      ts.setVisibleLogicalRange(r)
      res()
    }, 0))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }

  // (review R4 F1) THE OWED WINDOW, A REPORT THAT DISAGREES: an asked view whose state is owed until after the frame, and
  // the library then draws and reports a different view (a clamp, a set-then-correct move landing back at the present)
  // before that state lands. The reported path must put every tag where the reported view needs it: setting the state
  // alone is a no-op there (it still holds the old value), so the candle's tag would stay at the asked value.
  it('P1: an asked view the library then draws differently, reported before the owed state lands', async () => {
    const { n } = await mount()
    const ts = R.facade.timeScale()
    act(() => { ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 }) })
    act(() => { R.ts.paint() })
    await wait(60)
    const on = onCount()
    expect(on).toBeGreaterThan(0)
    await press(ts, { from: -33.5, to: 33.5 }, 'timer')
    expect(onCount()).toBe(0)
    R.ts.pending = { from: n - 64, to: n + 3 }; R.ts.paint()      // the library reports the present before the owed timer
    await wait(720)
    expect(onCount()).toBe(on)
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)

  // (review R4 F3) THE REF IS THE CANDLE TAG'S AUTHORITY: a render inside the owed window (the state still says the view is
  // off, the ref says it is back) re-runs the candle-tag effect, which must not put the asked view's tag back the old way.
  it('P2: a render inside the owed window keeps the candle tag the ref says', async () => {
    const { n, candles, rerender } = await mount()
    const ts = R.facade.timeScale()
    act(() => { ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 }) })
    act(() => { R.ts.paint() })
    await wait(60)
    expect(candles.tag).toBe(true)
    await press(ts, { from: -33.5, to: 33.5 }, 'timer')
    act(() => { R.ts.paint() })
    await wait(60)                                                 // (the state lands: off)
    expect(candles.tag).toBe(false)
    expect(document.querySelector('[aria-label="Scroll to present day"]')).not.toBe(null)
    await press(ts, { from: n - 64, to: n + 3 }, 'timer')          // back, asked: the ref false, the state (true) owed
    expect(candles.tag).toBe(true)
    act(() => { rerender({ showMaLabels: true, chartType: 'hollow' }) })   // a render in the window: the candle-tag effect re-runs
    expect(document.querySelector('[aria-label="Scroll to present day"]')).not.toBe(null)   // (non-vacuity: the state still owed)
    expect(candles.tag).toBe(true)
    act(() => { R.ts.paint() })
    await wait(60)
    expect(candles.tag).toBe(true)
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)

  for (const [name, kind] of [['T4', 'timer'], ['T5', 'event']]) {
    it(`${name}: a press from ${kind === 'timer' ? 'a timer' : 'an input event'} renders nothing before the library draws the moved view, every tag already final`, async () => {
      const { n } = await mount()
      const ts = R.facade.timeScale()
      act(() => { ts.setVisibleLogicalRange({ from: n - 64, to: n + 3 }) })
      act(() => { R.ts.paint() })
      await wait(60)
      const btn = () => document.querySelector('[aria-label="Scroll to present day"]')
      expect(btn()).toBe(null)                                       // (at the present: no button)
      const on = onCount()
      expect(on).toBeGreaterThan(0)
      // off screen
      const c0 = R.commits
      await press(ts, { from: -33.5, to: 33.5 }, kind)
      expect(R.ts.pending).not.toBe(null)                            // (the library has not drawn it yet)
      expect(onCount()).toBe(0)                                      // every tag already off...
      expect(R.commits).toBe(c0)                                     // ...and not one React commit inside the press
      act(() => { R.ts.paint() })
      expect(onCount()).toBe(0)
      await wait(60)
      expect(R.commits).toBeGreaterThan(c0)                          // (non-vacuity: the state lands after the frame, counted)
      expect(btn()).not.toBe(null)                                   // the to-present button with it
      expect(onCount()).toBe(0)
      // back to the present: the tags on again before the frame, still no commit in the press
      const c1 = R.commits
      await press(ts, { from: n - 64, to: n + 3 }, kind)
      expect(R.ts.pending).not.toBe(null)
      expect(onCount()).toBe(on)
      expect(R.commits).toBe(c1)
      act(() => { R.ts.paint() })
      await wait(60)
      expect(onCount()).toBe(on)
      expect(btn()).toBe(null)
      cleanup()
      vi.unstubAllGlobals()
    }, 90000)
  }
})
