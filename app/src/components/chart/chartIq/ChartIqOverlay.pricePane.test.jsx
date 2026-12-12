// Chart IQ's marks stay on the PRICE pane (live site 2026-11-28, FLYW 1D jumped to 6/2/2023: levels and labels sat in the
// VOLUME pane). The overlay spans the whole chart container, so a price below the visible range converts to a y inside the
// volume pane; a line there is drawn on nothing it belongs to. v6 keeps that rule for lines, and adds the tag column's: a
// level off the pane draws no line, but its TAG is never hidden: it is pinned at the pane's edge (▲ / ▼) and a click fits
// the price scale to it. Synthetic payload: __fixtures__/syntheticV6.json.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqOverlay from './ChartIqOverlay'
import { buildPlan, defaultAreas } from './chartIqPlan'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

// container 400 tall: the price pane is the top 300 px; y = (130 - p) * 10, so 100..130 is on the pane, 98 sits in volume
const PANE_H = 300
const TIMES = FIX.bars.map((b) => b.t)
const CANDLES = FIX.bars.map((b) => ({ time: b.t, high: b.h, low: b.l }))
const X = (t) => { const k = TIMES.indexOf(t); return k < 0 ? null : 10 + k * 8 }

function mount(top = 130, payload = FIX) {
  const setVisibleRange = vi.fn()
  const chart = {
    timeScale: () => ({ timeToCoordinate: X, options: () => ({ barSpacing: 8 }), subscribeVisibleTimeRangeChange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(), unsubscribeVisibleTimeRangeChange: vi.fn(), unsubscribeVisibleLogicalRangeChange: vi.fn() }),
    priceScale: () => ({ width: () => 60 }),
  }
  const series = {
    primitives: [], attachPrimitive: (p) => series.primitives.push(p), detachPrimitive: () => {},
    priceToCoordinate: (p) => (top - p) * 10,
    coordinateToPrice: (y) => top - y / 10,
    getPane: () => ({ getHeight: () => PANE_H, paneIndex: () => 0 }),
    priceScale: () => ({ options: () => ({ mode: 0 }), setVisibleRange, applyOptions() {} }),
  }
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: 800 })   // desktop: the overlay treats <= 640 px as a phone
  Object.defineProperty(el, 'clientHeight', { value: 400 })
  const r = render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }}
    plan={buildPlan(payload, TIMES, defaultAreas())} candles={CANDLES} />)
  return { ...r, setVisibleRange, series, scaleTo: (t) => { top = t } }
}

describe('Chart IQ marks stay on the price pane', () => {
  it('a level on the pane draws its line; one below it draws no line', () => {
    const { container } = mount()
    expect(container.querySelector('[data-mark-id="sr:104.00"]')).not.toBeNull()
    expect(container.querySelector('[data-mark-id="sr:98.00"]')).toBeNull()       // y 320: the volume pane
    expect(container.querySelector('[data-mark-id="sr:125.00"]')).not.toBeNull()
  })

  it('its tag is never hidden: pinned at the bottom edge with an arrow, and a click fits the scale to it', () => {
    const { container, setVisibleRange } = mount()
    const tags = [...container.querySelectorAll('[data-chart-iq-tag]')]
    expect(tags).toHaveLength(5)
    const pinned = tags.find((g) => g.getAttribute('data-pinned') === 'bottom')
    expect(pinned.textContent).toContain('▼ S 98.00')
    const y = Number(pinned.querySelector('rect').getAttribute('y')) + 8
    expect(y).toBeLessThanOrEqual(PANE_H)
    fireEvent.click(pinned)
    expect(setVisibleRange).toHaveBeenCalledTimes(1)
    const { from, to } = setVisibleRange.mock.calls[0][0]
    expect(from).toBeLessThan(98); expect(to).toBeGreaterThan(125)
  })

  it('a price above the pane is pinned at the top', () => {
    const { container } = mount(120)                          // 125 is now above the pane
    const pinned = [...container.querySelectorAll('[data-chart-iq-tag]')].find((g) => g.getAttribute('data-pinned') === 'top')
    expect(pinned.textContent).toContain('▲ R 125.00')
  })

  it('a sloped line crossing the pane edge keeps its visible part, clipped to the price pane', () => {
    // v9+: a trendline is drawn to its last pivot plus a short projection (PROJ_MAX_BARS), no longer to the right edge,
    // so the line itself must cross the edge: 90 (y 400, volume) on bar 2 rising to 110 (y 200, on the pane) on bar 30
    const p = JSON.parse(JSON.stringify(FIX))
    const tr = p.areas.trend.find((m) => m.type === 'line')
    tr.pts = [{ d: TIMES[2], p: 90 }, { d: TIMES[30], p: 110 }]
    const { container } = mount(130, p)
    const line = container.querySelector('[data-chart-iq-line="line"]')
    expect(line).not.toBeNull()
    const rect = container.querySelector('clipPath rect')
    expect(Number(rect.getAttribute('height'))).toBe(PANE_H)
    expect(line.getAttribute('clip-path')).toMatch(/^url\(#/)
  })

  it('a line wholly below the pane (pivots and projection all in the volume pane) draws nothing', () => {
    const { container } = mount()                             // the fixture's line: 90 -> 98.4, y 400 -> 316, all > 300
    expect(container.querySelector('[data-chart-iq-line="line"]')).toBeNull()
  })

  it('(2026-12-12) a price scale that moved alone moves the marks, with no pan', async () => {
    const { container, series, scaleTo } = mount()
    expect(container.querySelector('[data-mark-id="sr:98.00"]')).toBeNull()
    scaleTo(120)                                             // 98 is now at y 220, on the price pane
    await act(async () => { for (const p of series.primitives) for (const v of p.paneViews()) v.renderer().draw() })
    expect(container.querySelector('[data-mark-id="sr:98.00"]')).not.toBeNull()
  })
})
