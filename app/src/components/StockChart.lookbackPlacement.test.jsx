// BEHAVIOURAL rails for the lookback (3M / 6M / YTD / 1Y / 5Y / Origin) bar's geometry, on the real
// StockChart with lightweight-charts stubbed:
//
// 1. IT FIRST APPEARS WHERE IT STAYS. Measured in WebKit (route-mocked /api): the bar painted at its
//    CSS fallback, then at the time-axis fallback, then jumped up when the separate Volume pane
//    mounted and the host's `--time-axis-min-height` landed (Ticker Hub 390: y 461 -> 415; 834:
//    863 -> 787; desktop TickerPopup 666 -> 611; /charts 1200: 674 -> 519). Now it is hidden
//    (`.rangeBar:not([data-placed])`) until `lookbackPlacementSettled` says the anchor is final,
//    or `LOOKBACK_REVEAL_MAX_MS` passes. After: one position, first paint, at every one of those.
// 2. ITS WIDTH CAP COMES FROM THE MEASURED PRICE SCALE. The hub's scrolling bar was capped at a
//    guessed `100% - 96px`; StockChart now publishes `priceScale('right').width()` as
//    `--price-axis-w` on the bar itself, and the cap reads that (StockChart.module.css).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const S = vi.hoisted(() => ({ paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [] }))

vi.mock('lightweight-charts', () => {
  const makeSeries = (isVolume) => ({
    setData: () => {}, update: () => {}, applyOptions: () => {}, options: () => ({}),
    // the VOLUME series answers with the pane the test says it is in (null = not created yet)
    getPane: () => (isVolume
      ? (S.volPane == null ? null : { paneIndex: () => S.volPane, getHeight: () => S.paneHeights[S.volPane] || 0, setStretchFactor: () => {}, getSeries: () => [] })
      : { paneIndex: () => 0, getHeight: () => S.paneHeights[0], setStretchFactor: () => {}, getSeries: () => [] }),
    priceScale: () => ({ applyOptions: () => {}, width: () => S.axisW }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
    priceFormatter: () => ({ format: (v) => String(v) }), data: () => [], moveToPane: () => {},
  })
  const Histogram = { __volume: true }
  const chart = {
    addSeries: (type) => makeSeries(type === Histogram), addCustomSeries: () => makeSeries(true), removeSeries: () => {},
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => S.axisW, options: () => ({ visible: S.axisVisible }) }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => S.axisH,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
      subscribeSizeChange: (fn) => { S.sizeSubs.push(fn) }, unsubscribeSizeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => S.paneHeights.map((h, i) => ({ getHeight: () => h, paneIndex: () => i, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], attachPrimitive: () => {} })),
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: Histogram, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {},
    createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const { default: StockChart } = await import('./StockChart')
const { LOOKBACK_REVEAL_MAX_MS, lookbackPlacementSettled } = await import('./chart/chromeGeometry')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { addInstance, setInstanceInput } = await import('./chart/engine/instanceControls')
const registry = await import('./chart/engine/nativeRegistry')
const { lastCreatedInstance } = await import('./chart/discoveryCatalog')
const { volumePaneRequired, nativeVolumeOwnsPane } = await import('./chart/engine/volumePresentation')

const bars = Array.from({ length: 60 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})
const frames = (n = 4) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) })
const rangeBar = () => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '3M')
  return b ? b.parentElement : null
}
const mount = () => render(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector volumeSeparatePane />)
const toolbars = () => [...document.querySelectorAll('[data-chrome="chart-tools"]')]

// jsdom lays nothing out, so every clientHeight is 0 and the sampler (which places nothing on a
// zero-height chart) would never run its placement branch: give elements a height.
const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
afterEach(() => { Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight) })
beforeEach(() => {
  cleanup()
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  Object.assign(S, { paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [] })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})

describe('the lookback bar appears only at the anchor it keeps', () => {
  it('while the separate Volume pane does not exist yet, the bar is rendered but not placed', async () => {
    mount()
    await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
    await frames()
    expect(rangeBar().hasAttribute('data-placed')).toBe(false)
  })

  it('once the volume pane exists WITH a height, the very next frames place it', async () => {
    mount()
    await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
    await frames()
    S.paneHeights = [300, 0]; S.volPane = 1 // created, not laid out yet
    await frames()
    expect(rangeBar().hasAttribute('data-placed')).toBe(false)
    S.paneHeights = [240, 60]
    await frames()
    expect(rangeBar().hasAttribute('data-placed')).toBe(true)
  })

  it('in a short price pane it waits for the pointer, and in a taller one it does not (2026-12-26)', async () => {
    mount()
    await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
    const tight = (is) => vi.waitFor(() => expect(rangeBar().hasAttribute('data-tight')).toBe(is), { timeout: 3000 }) // a still chart looks every 250 ms
    S.paneHeights = [240, 60]; S.volPane = 1
    await tight(true)
    S.paneHeights = [320, 60]
    await tight(false)
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/@media \(hover: hover\) \{ \.wrapper:not\(:hover\) \.rangeBar\[data-tight\]:not\(:has\(:focus-visible\)\) \{ opacity: 0; \} \}/)
  })

  it('a host axis reserve that has not landed yet holds it hidden too', async () => {
    const style = document.createElement('style')
    style.textContent = '.axis-host { --time-axis-min-height: 80px; }'
    document.head.appendChild(style)
    try {
      S.paneHeights = [240, 60]; S.volPane = 1; S.axisH = 28
      render(<div data-axis-reserve-host=""><StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector volumeSeparatePane className="axis-host" /></div>)
      await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
      await frames()
      expect(rangeBar().hasAttribute('data-placed')).toBe(false)
      S.axisH = 80
      await frames()
      expect(rangeBar().hasAttribute('data-placed')).toBe(true)
    } finally { style.remove() }
  })

  it('a volume pane that never arrives cannot keep it hidden: the time limit, and only it, reveals it', async () => {
    // The clock is the one the sampler reads, moved by the test: no real wait, and nothing but
    // the elapsed time changes between the three reads.
    const realNow = performance.now.bind(performance)
    let skew = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + skew)
    try {
      mount()
      await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
      await frames()
      expect(rangeBar().hasAttribute('data-placed')).toBe(false)
      skew = LOOKBACK_REVEAL_MAX_MS - 700 // real time since the bar mounted is well under 700ms here
      await frames()
      expect(rangeBar().hasAttribute('data-placed'), 'revealed before the limit').toBe(false)
      skew = LOOKBACK_REVEAL_MAX_MS + 200
      await frames()
      expect(rangeBar().hasAttribute('data-placed')).toBe(true)
    } finally { spy.mockRestore() }
  })

  it('a GUEST-only volume pane (native Volume removed, an MA sent to it) does not hold the bar: there is no volume series, so the fallback anchor is final', async () => {
    // Built through the shipped writers, as volumePaneResidency.test.js does.
    let cs = mergeChartSettings(JSON.stringify({ volume: { visible: true, separatePane: true } }))
    const added = addInstance(cs, 'movingAverage', registry)
    const id = lastCreatedInstance(cs, added).instanceId
    cs = setInstanceInput(added, id, 'source', 'volume', registry)
    const gone = { ...cs, volume: { ...cs.volume, removed: true } }
    const opts = { cs: gone, instances: gone.indicatorInstances, shown: false }
    // PREMISE: the pane is required (a guest holds it) while the native bars are not in it.
    expect(volumePaneRequired(opts)).toBe(true)
    expect(nativeVolumeOwnsPane(opts)).toBe(false)
    const realNow = performance.now.bind(performance)
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => realNow()) // the limit never passes here
    try {
      render(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector settingsOverride={gone} />)
      await vi.waitFor(() => expect(rangeBar()).not.toBeNull(), { timeout: 5000 })
      await frames()
      expect(rangeBar().hasAttribute('data-placed'), 'hidden waiting for a volume series that will never exist').toBe(true)
    } finally { spy.mockRestore() }
  })

  it('the stylesheet hides exactly the unplaced bar (the wire between the attribute and the paint)', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/(^|\n)\.rangeBar:not\(\[data-placed\]\)\s*\{\s*visibility:\s*hidden;\s*\}/)
  })
})

// (2026-11-29, zero shifts: rig 46308953737, the volume readout painted at its 76% fallback and jumped 92 px up) the
// volume pane's readout follows the lookback bar's rule: hidden until it sits at the volume pane's top.
const { volumeLegendPlaced } = await import('./chart/chromeGeometry')
const volLegend = () => document.querySelector('[class*="volLegend"]')
describe('the volume readout appears only at the top of the volume pane', () => {
  it('volumeLegendPlaced: a volume pane with a height, or the first pane; never before the series has a pane', () => {
    expect(volumeLegendPlaced([300], null)).toBe(false)
    expect(volumeLegendPlaced([300, 0], 1)).toBe(false)
    expect(volumeLegendPlaced([240, 60], 1)).toBe(true)
    expect(volumeLegendPlaced([300], 0)).toBe(true)
  })

  it('rendered but not placed while the volume pane has no height; placed in the frames after it has one', async () => {
    // the labeled blank volume pane (breadth): its readout renders without a crosshair row, which this stub has none of
    render(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector blankVolume />)
    await vi.waitFor(() => expect(volLegend()).not.toBeNull(), { timeout: 5000 })
    await frames()
    expect(volLegend().hasAttribute('data-placed')).toBe(false)
    S.paneHeights = [300, 0]; S.volPane = 1
    await frames()
    expect(volLegend().hasAttribute('data-placed')).toBe(false)
    S.paneHeights = [240, 60]
    await frames()
    expect(volLegend().hasAttribute('data-placed')).toBe(true)
  })

  it('the stylesheet hides exactly the unplaced readout', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/(^|\n)\.volLegend:not\(\[data-placed\]\)\s*\{\s*visibility:\s*hidden;\s*\}/)
  })
})

// ⚡ (2026-11-27, the board switch) THE CHROME SAMPLER'S FIRST PASS RUNS IN THE FRAME, NOT IN THE COMMIT. It ran inside
// the mount's passive effects: its first layout read (`container.clientHeight`) forced the freshly committed board's
// style and layout in the middle of the click task, and its writes (`--price-pane-top`, `--lookback-bottom` on the
// wrapper, inherited by the whole chart) made the next effect's read restyle the chart again (trace: 238 elements,
// 1.6-3.2 ms, twice per chart per switch). It now waits for the next animation frame (before that frame paints), so
// it measures the layout the frame computes anyway. These rails drive the frames by hand.
describe('the chrome sampler measures in the frame, not inside the commit', () => {
  let queue = []
  const flushFrame = () => act(() => { const due = queue; queue = []; for (const fn of due) fn(performance.now()) })
  beforeEach(() => {
    queue = []
    vi.stubGlobal('requestAnimationFrame', (fn) => { queue.push(fn); return queue.length })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })
  afterEach(() => { vi.unstubAllGlobals() })

  // The chart is ready (the chartReady effects subscribed) with NO frame run yet.
  const mountReady = async () => {
    const r = mount()
    await vi.waitFor(() => expect(S.sizeSubs.length).toBeGreaterThan(0), { timeout: 5000 })
    await act(async () => {})
    return r.container.firstElementChild
  }

  it('nothing is placed until the frame runs; the first frame places it', async () => {
    const wrapper = await mountReady()
    expect(wrapper.style.getPropertyValue('--lookback-bottom'), 'measured inside the commit').toBe('')
    expect(queue.length, 'the first pass waits for a frame').toBeGreaterThan(0)
    await flushFrame()
    expect(wrapper.style.getPropertyValue('--lookback-bottom')).toMatch(/^\d+px$/)
  })

  it('a ResizeObserver delivery before that frame takes the first pass there (the effect ran inside a frame callback)', async () => {
    // The browser delivers an observer's first notification after the frame's layout, before its paint. An effect run
    // inside an animation-frame callback asked for the NEXT frame; the delivery is what keeps the first paint placed.
    const observers = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { this.cb = cb; this.els = []; observers.push(this) }
      observe(el) { this.els.push(el) }
      unobserve() {}
      disconnect() { this.els = [] }
    })
    const wrapper = await mountReady()
    expect(wrapper.style.getPropertyValue('--lookback-bottom')).toBe('')
    act(() => {
      for (const o of observers) {
        for (const el of o.els) {
          if (!wrapper.contains(el)) continue
          try { o.cb([{ target: el, contentRect: { width: 600, height: 400 } }], o) } catch { /* another observer's shape */ }
        }
      }
    })
    expect(wrapper.style.getPropertyValue('--lookback-bottom'), 'placed by the delivery, no frame run').toMatch(/^\d+px$/)
  })

  it('an unarranged chart (Price on top) leaves --price-pane-top unset: every reader falls back to 0px', async () => {
    const wrapper = await mountReady()
    for (let i = 0; i < 4; i++) await flushFrame()
    expect(wrapper.style.getPropertyValue('--lookback-bottom')).toMatch(/^\d+px$/) // the sampler did run
    expect(wrapper.style.getPropertyValue('--price-pane-top')).toBe('')
  })

  it('every reader of --price-pane-top falls back to 0px (what makes leaving it unset identical)', () => {
    const walk = (dir) => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n)
      return statSync(p).isDirectory() ? walk(p) : [p]
    })
    const files = walk(join(process.cwd(), 'src')).filter((p) => /\.(css|jsx?)$/.test(p) && !/\.test\./.test(p))
    let readers = 0
    for (const f of files) {
      // comments mention the variable (`var(--price-pane-top)` in prose); only code reads it
      const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
      for (const m of src.matchAll(/var\(--price-pane-top([^)]*)\)/g)) {
        readers++
        expect(m[1].trim(), `${f}: ${m[0]}`).toBe(', 0px')
      }
    }
    expect(readers).toBeGreaterThan(3)
  })

  it('the sampler writes --lookback-bottom AFTER its layout reads (a changed value is not flushed mid-pass)', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const start = src.indexOf('const revealRangeBar = (rb) =>')
    // the chrome loop's line, with or without the board keep-alive's pause gate (#2901)
    const loopAt = src.slice(start).search(/const loop = createAdaptiveFrameLoop\(\{ tick(, gate: boardLoopGate\(boardVisibilityRef\.current\))? \}\)/)
    expect(loopAt, 'the chrome loop line after revealRangeBar').toBeGreaterThan(0)
    const end = start + loopAt
    const body = src.slice(start, end)
    const write = body.indexOf("setProperty('--lookback-bottom'")
    expect(write).toBeGreaterThan(0)
    for (const read of ['stack.getBoundingClientRect()', 'leg.getBoundingClientRect()', 'pinPriceTable(priceTableRef.current)', 'paneLegendRefs.current.forEach(pinPaneLegend)']) {
      const at = body.indexOf(read)
      expect(at, read).toBeGreaterThan(0)
      expect(write, `--lookback-bottom is written before ${read}`).toBeGreaterThan(at)
    }
  })
})

describe('the price-scale width is published for the hub range bar cap', () => {
  // ⚡ (2026-11-27) ON ITS TWO READERS, NOT THE WRAPPER: a custom property on the wrapper is inherited by the whole chart,
  // so every new width restyled all of it (trace: 311 elements, 1.9-3.8 ms a switch). Same value, same element, same pixels.
  it('the lookback bar and the scale toggle carry --price-axis-w = priceScale("right").width(), and follow it', async () => {
    const { container } = mount()
    await vi.waitFor(() => expect(S.sizeSubs.length).toBeGreaterThan(0), { timeout: 5000 })
    const toggle = () => container.querySelector('[aria-label="Price scale"]')
    await vi.waitFor(() => expect(rangeBar()?.style.getPropertyValue('--price-axis-w')).toBe('76px'), { timeout: 5000 })
    expect(toggle(), 'the scale toggle is drawn').not.toBeNull()
    expect(toggle().style.getPropertyValue('--price-axis-w')).toBe('76px')
    S.axisW = 93 // a four-digit price widens the scale
    act(() => { S.sizeSubs.forEach((fn) => fn()) })
    expect(rangeBar().style.getPropertyValue('--price-axis-w')).toBe('93px')
    expect(toggle().style.getPropertyValue('--price-axis-w')).toBe('93px')
  })

  // (2026-11-30, zero shifts) the scale toggle is never drawn at its CSS fallback position: hidden (no data-axis-w) until it
  // carries the published width, then drawn where that width puts it
  it('the scale toggle is hidden until it carries the chart width, then shown at it', async () => {
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.scaleToggle:not\(\[data-axis-w\]\)\s*\{\s*visibility:\s*hidden;?\s*\}/)
    S.axisW = 76
    const { container } = mount()
    const toggle = () => container.querySelector('[aria-label="Price scale"]')
    await vi.waitFor(() => expect(toggle()?.style.getPropertyValue('--price-axis-w')).toBe('76px'), { timeout: 5000 })
    expect(toggle().hasAttribute('data-axis-w'), 'shown once it carries the width').toBe(true)
  })

  // (review of #3428, N1) a first 0-width report (the axis not laid out) never marks it: it would show at right:0 and jump
  it('a 0-width first report does not mark the toggle; the real width does; a hidden right scale still marks it', async () => {
    S.axisW = 0
    const { container, unmount } = mount()
    const toggle = () => container.querySelector('[aria-label="Price scale"]')
    await vi.waitFor(() => expect(S.sizeSubs.length).toBeGreaterThan(0), { timeout: 5000 })
    await vi.waitFor(() => expect(toggle()).not.toBeNull(), { timeout: 5000 })
    expect(toggle().hasAttribute('data-axis-w'), 'marked at width 0').toBe(false)
    S.axisW = 76
    act(() => { S.sizeSubs.forEach((fn) => fn()) })
    expect(toggle().style.getPropertyValue('--price-axis-w')).toBe('76px')
    expect(toggle().hasAttribute('data-axis-w')).toBe(true)
    unmount()
    S.sizeSubs.length = 0
    S.axisW = 0
    S.axisVisible = false
    const off = mount()
    await vi.waitFor(() => expect(off.container.querySelector('[aria-label="Price scale"]')?.hasAttribute('data-axis-w'), 'never shown with the right scale off').toBe(true), { timeout: 5000 })
  })

  it('(red first) the wrapper does not carry it: a new width restyles two small subtrees, not the whole chart', async () => {
    const { container } = mount()
    await vi.waitFor(() => expect(rangeBar()?.style.getPropertyValue('--price-axis-w')).toBe('76px'), { timeout: 5000 })
    await vi.waitFor(() => expect(toolbars().map((el) => el.style.getPropertyValue('--price-axis-w'))).toEqual(['76px']), { timeout: 5000 })
    expect(container.firstElementChild.style.getPropertyValue('--price-axis-w')).toBe('')
    // ...nor does anything else above a reader: the bar, the toggle, the chart's More door and the toolbar each carry their own
    const carriers = [...container.querySelectorAll('*')].filter((el) => el.style?.getPropertyValue('--price-axis-w'))
    expect(carriers).toEqual(expect.arrayContaining([rangeBar(), container.querySelector('[aria-label="Price scale"]'), ...toolbars()]))
    expect(carriers.filter((el) => carriers.some((other) => other !== el && el.contains(other)))).toEqual([])
  })

  // (2026-12-29) the drawing toolbar ends at the measured price scale (12-27) by the width written on ITSELF
  it('(red first) the drawing toolbar carries the width of the candles\' price scale, and follows it', async () => {
    const { container } = mount()
    await vi.waitFor(() => expect(toolbars().map((el) => el.style.getPropertyValue('--price-axis-w'))).toEqual(['76px']), { timeout: 5000 })
    S.axisW = 93
    act(() => { container.querySelector('[data-chrome="chart-tools"]').parentElement.querySelector('div').dispatchEvent(new Event('pointermove', { bubbles: true })); window.dispatchEvent(new Event('resize')) })
    await frames(3)
    expect(toolbars().map((el) => el.style.getPropertyValue('--price-axis-w'))).toEqual(['93px'])
  })

  it('a toolbar that mounts after the width is known takes it at mount (its ref), as it inherited it before', async () => {
    const ui = (tools) => <StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector volumeSeparatePane showDrawingTools={tools} />
    const { rerender } = render(ui(true))
    await vi.waitFor(() => expect(toolbars().map((el) => el.style.getPropertyValue('--price-axis-w'))).toEqual(['76px']), { timeout: 5000 })
    rerender(ui(false))
    expect(toolbars()).toEqual([])
    rerender(ui(true))
    expect(toolbars().map((el) => el.style.getPropertyValue('--price-axis-w')), 'the first commit drew it at its CSS fallback').toEqual(['76px'])
  })

  it('every toolbar StockChart mounts is told to it, and a new width is not inherited by the buttons inside', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const mounts = src.match(/<ChartToolbar\b[^>]*?>?/g) || []
    expect(mounts.length).toBeGreaterThan(0)
    expect((src.match(/rootRef=\{toolbarRootRef\}/g) || []).length).toBe(mounts.length)
    const css = readFileSync(join(process.cwd(), 'src/components/chart/ChartToolbar.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const reg = /@property --price-axis-w\s*\{([^}]*)\}/.exec(css)
    expect(reg, 'the width is registered').toBeTruthy()
    expect(reg[1]).toMatch(/inherits:\s*false/)
    // a registered `initial-value` would replace every reader's own fallback
    expect(reg[1]).not.toMatch(/initial-value/)
    const readers = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[2].includes('var(--price-axis-w')).map((m) => m[1].trim())
    expect(readers).toEqual(['.toolbar', '.toolbar'])
  })

  // Every element that reads --price-axis-w must be one StockChart writes it ON (applyPriceAxisW), never one that would
  // inherit it from the wrapper. Each allowed reader names the call that writes it, and the test checks that call exists.
  const PRICE_AXIS_W_READERS = {
    rangeBar: ['applyPriceAxisW(rangeBarRef.current)', 'the hub range bar is capped left of the price scale'],
    scaleToggle: ['applyPriceAxisW(scaleToggleRef.current)', 'the scale toggle sits on the price scale'],
    chartMoreDoor: ['applyPriceAxisW(chartDoorRef.current)', 'the touch More door (Lane Y7, #5691) sits left of the price scale, never over its top label'],
  }
  it('every reader of --price-axis-w is an element that carries it (nothing else inherited it)', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[2].includes('var(--price-axis-w')).map((m) => m[1].trim())
    expect(rules.length).toBeGreaterThan(0)
    const allowed = new RegExp(`\\.(${Object.keys(PRICE_AXIS_W_READERS).join('|')})$`)
    for (const sel of rules) expect(sel, sel).toMatch(allowed)
    const src = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    for (const [cls, [writer]] of Object.entries(PRICE_AXIS_W_READERS)) expect(src.includes(writer), `${cls} is written by ${writer}`).toBe(true)
  })

  it('a bar that mounts after the width is known takes it at mount (its ref), as it inherited it before', async () => {
    const { container, rerender } = mount()
    await vi.waitFor(() => expect(rangeBar()?.style.getPropertyValue('--price-axis-w')).toBe('76px'), { timeout: 5000 })
    rerender(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector={false} volumeSeparatePane />)
    expect(rangeBar()).toBeNull()
    rerender(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector volumeSeparatePane />)
    expect(rangeBar().style.getPropertyValue('--price-axis-w')).toBe('76px')
    expect(container).toBeTruthy()
  })

  it('the hub cap reads that variable, not a guessed width', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const m = /:global\(\[data-ticker-hub-chart\]\) \.rangeBar \{([^}]*)\}/.exec(css)
    expect(m, 'hub .rangeBar rule').toBeTruthy()
    expect(m[1]).toMatch(/max-width:\s*calc\(100% - 8px - var\(--price-axis-w, 88px\) - 4px\)/)
  })
})

describe('lookbackPlacementSettled, the pure rule', () => {
  it('no reserve requested and no volume pane expected: settled at once, whatever the axis reads', () => {
    expect(lookbackPlacementSettled({ volumePaneExpected: false })).toBe(true)
    expect(lookbackPlacementSettled({ volumePaneExpected: false, timeAxisMinHeight: 0, timeAxisHeight: 0 })).toBe(true)
  })
  it('a reserve requested: not settled until the axis reaches it', () => {
    expect(lookbackPlacementSettled({ volumePaneExpected: false, timeAxisMinHeight: 80, timeAxisHeight: 28 })).toBe(false)
    expect(lookbackPlacementSettled({ volumePaneExpected: false, timeAxisMinHeight: 80, timeAxisHeight: 80 })).toBe(true)
  })
  it('volume expected: null index or a zero-height pane waits; a laid-out pane settles', () => {
    expect(lookbackPlacementSettled({ volumePaneExpected: true, volumeIndex: null, paneHeights: [300] })).toBe(false)
    expect(lookbackPlacementSettled({ volumePaneExpected: true, volumeIndex: 1, paneHeights: [300, 0] })).toBe(false)
    expect(lookbackPlacementSettled({ volumePaneExpected: true, volumeIndex: 1, paneHeights: [240, 60] })).toBe(true)
  })
  it('volume at the very top (index 0) takes the fallback by design, so it is settled even with no height read', () => {
    expect(lookbackPlacementSettled({ volumePaneExpected: true, volumeIndex: 0, paneHeights: [] })).toBe(true)
  })
})
