/* The phone chart's touch scrub, driven with synthetic touch pointer events and a fake chart whose crosshair the test
 * moves (the library's tracking mode is what moves it on a device; here the test plays the library). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, cleanup } from '@testing-library/react'
import { useRef } from 'react'

const tap = vi.hoisted(() => vi.fn())
vi.mock('../mobile/haptics', () => ({ default: { tap }, tap }))

const { default: useTouchScrub, SCRUB_TICK_MIN_MS, EXIT_ON_TOUCH_END, firstVisibleBase } = await import('./useTouchScrub')

function fakeChart({ visibleFrom = 10 } = {}) {
  const handlers = new Set()
  const series = {
    dataByIndex: (i) => ({ open: 100 + i, high: 0, low: 0, close: 100 + i }),
  }
  return {
    series,
    applied: [],
    applyOptions(o) { this.applied.push(o) },
    subscribeCrosshairMove: (fn) => handlers.add(fn),
    unsubscribeCrosshairMove: (fn) => handlers.delete(fn),
    timeScale: () => ({ getVisibleLogicalRange: () => ({ from: visibleFrom, to: visibleFrom + 50 }) }),
    handlers,
    /** The library moving the crosshair onto bar `i` (time 1000 + i). */
    cross(i, close = 200 + i) {
      const seriesData = new Map([[series, { open: close - 1, high: close + 1, low: close - 2, close }]])
      for (const fn of handlers) fn({ point: { x: i, y: 10 }, time: 1000 + i, seriesData })
    },
    leave() { for (const fn of handlers) fn({ point: undefined, time: undefined, seriesData: new Map() }) },
  }
}

const ptr = (el, type, { id = 1, x = 50, y = 50, pointerType = 'touch' } = {}) => {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, { pointerId: id, clientX: x, clientY: y, pointerType })
  el.dispatchEvent(e)
}

function mount({ enabled = true, tool = null, axisW = 0, chart = fakeChart() } = {}) {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 })
  document.body.appendChild(el)
  const scrubs = []
  const dbl = vi.fn()
  const hook = renderHook(({ on }) => {
    const chartRef = useRef(chart)
    const containerRef = useRef(el)
    const seriesRef = useRef(chart.series)
    const activeToolRef = useRef(tool)
    const onScrubRef = useRef((b) => scrubs.push(b))
    const onDoubleTapRef = useRef(dbl)
    const axisRef = useRef(() => axisW)
    useTouchScrub({ enabled: on, chartReady: true, chartRef, containerRef, seriesRef, activeToolRef,
      onScrubRef, onDoubleTapRef, axisWidthOf: axisRef.current })
  }, { initialProps: { on: enabled } })
  return { el, chart, scrubs, dbl, hook }
}

let now = 0
beforeEach(() => {
  tap.mockClear()
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.innerHTML = '' })

describe('useTouchScrub', () => {
  it('lifting the finger ends the scrub: the chart is set to leave tracking mode on touch end', () => {
    const { chart } = mount()
    expect(chart.applied).toContainEqual({ trackingMode: { exitMode: EXIT_ON_TOUCH_END } })
  })

  it('a held finger reports the bar under it, with the first bar on screen as the base, and null on lift', () => {
    const { el, chart, scrubs } = mount()
    ptr(el, 'pointerdown')
    chart.cross(20)
    expect(scrubs.at(-1)).toMatchObject({ time: 1020, close: 220, base: 110 })   // base: bar 10 (visible from) open
    ptr(el, 'pointerup')
    expect(scrubs.at(-1)).toBeNull()
  })

  it('one haptic tick per bar crossed, none for a move within the same bar', () => {
    const { el, chart } = mount()
    ptr(el, 'pointerdown')
    chart.cross(20); now += 50
    chart.cross(20); now += 50   // same bar: no tick
    chart.cross(21); now += 50
    chart.cross(22)
    expect(tap).toHaveBeenCalledTimes(3)
  })

  it('a fast sweep is capped at one tick per SCRUB_TICK_MIN_MS', () => {
    const { el, chart } = mount()
    ptr(el, 'pointerdown')
    for (let i = 0; i < 10; i++) { chart.cross(30 + i); now += SCRUB_TICK_MIN_MS / 2 }
    expect(tap.mock.calls.length).toBe(5)
  })

  it('no finger on the chart (a mouse hover, a synced crosshair): no scrub, no tick', () => {
    const { el, chart, scrubs } = mount()
    chart.cross(20)
    ptr(el, 'pointerdown', { pointerType: 'mouse' })
    chart.cross(21)
    expect(scrubs).toEqual([])
    expect(tap).not.toHaveBeenCalled()
  })

  it('two fingers (a pinch) never scrub', () => {
    const { el, chart, scrubs } = mount()
    ptr(el, 'pointerdown', { id: 1 })
    ptr(el, 'pointerdown', { id: 2, x: 120 })
    chart.cross(20)
    expect(scrubs).toEqual([])
    expect(tap).not.toHaveBeenCalled()
  })

  it('a drawing tool armed: drawing keeps its own touch, nothing scrubs', () => {
    const { el, chart, scrubs } = mount({ tool: 'trendline' })
    ptr(el, 'pointerdown')
    chart.cross(20)
    expect(scrubs).toEqual([])
    expect(tap).not.toHaveBeenCalled()
  })

  it('off (a desktop chart): nothing is subscribed and the library default stands', () => {
    const { chart } = mount({ enabled: false })
    expect(chart.handlers.size).toBe(0)
    expect(chart.applied).toEqual([])
  })

  it('a double-tap on the plot is reported; a slow second tap, a moved tap and a scrub are not', () => {
    const { el, chart, dbl } = mount()
    const tapAt = (x, y = 50) => { ptr(el, 'pointerdown', { x, y }); now += 60; ptr(el, 'pointerup', { x, y }) }
    tapAt(100); now += 100; tapAt(104)
    expect(dbl).toHaveBeenCalledTimes(1)
    now += 1000
    tapAt(100); now += 600; tapAt(100)                       // too slow
    expect(dbl).toHaveBeenCalledTimes(1)
    now += 1000
    ptr(el, 'pointerdown', { x: 100 }); ptr(el, 'pointermove', { x: 160 }); now += 60; ptr(el, 'pointerup', { x: 160 })
    now += 100; tapAt(160)                                    // the first "tap" was a pan
    expect(dbl).toHaveBeenCalledTimes(1)
    now += 1000
    tapAt(100); now += 100
    ptr(el, 'pointerdown', { x: 100 }); chart.cross(5); now += 60; ptr(el, 'pointerup', { x: 100 })   // a scrub, not a tap
    expect(dbl).toHaveBeenCalledTimes(1)
  })

  it('a double-tap on the price axis is the axis reset, not the plot fit', () => {
    const { el, dbl } = mount({ axisW: 60 })
    const tapAt = (x) => { ptr(el, 'pointerdown', { x }); now += 60; ptr(el, 'pointerup', { x }) }
    tapAt(380); now += 100; tapAt(382)
    expect(dbl).not.toHaveBeenCalled()
    now += 1000
    tapAt(200); now += 100; tapAt(202)
    expect(dbl).toHaveBeenCalledTimes(1)
  })

  it('unmount while scrubbing tells the host the scrub ended', () => {
    const { el, chart, scrubs, hook } = mount()
    ptr(el, 'pointerdown')
    chart.cross(20)
    hook.unmount()
    expect(scrubs.at(-1)).toBeNull()
    expect(chart.handlers.size).toBe(0)
  })
})

describe('firstVisibleBase', () => {
  it('is the open of the first bar on screen, and null when the chart cannot say', () => {
    const c = fakeChart({ visibleFrom: 3.4 })
    expect(firstVisibleBase(c, c.series)).toBe(104)
    expect(firstVisibleBase({ timeScale: () => ({ getVisibleLogicalRange: () => null }) }, c.series)).toBeNull()
  })
})
