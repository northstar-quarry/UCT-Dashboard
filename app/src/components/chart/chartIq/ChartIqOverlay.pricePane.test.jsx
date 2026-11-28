// Chart IQ's levels stay on the PRICE pane (live site 2026-11-28, FLYW 1D jumped to 6/2/2023: "Buy 22.59", "ER gap · HVC
// 21.81", "Unfilled gap 11/4 ..." sat in the VOLUME pane). The overlay spans the whole chart container, so a price below the
// visible range converts to a y inside the volume pane; a label or line there is drawn on nothing it belongs to. A level off
// the price pane draws neither its line nor its label; one on it draws both.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render } from '@testing-library/react'
import ChartIqOverlay from './ChartIqOverlay'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

// container 400 tall: the price pane is the top 300 px (prices 10..40, y = (40 - p) * 10), volume below it
const PANE_H = 300
const chart = {
  timeScale: () => ({ timeToCoordinate: () => 200, subscribeVisibleTimeRangeChange: vi.fn(), subscribeVisibleLogicalRangeChange: vi.fn(),
    unsubscribeVisibleTimeRangeChange: vi.fn(), unsubscribeVisibleLogicalRangeChange: vi.fn() }),
}
const series = { priceToCoordinate: (p) => (40 - p) * 10, getPane: () => ({ getHeight: () => PANE_H, paneIndex: () => 0 }) }
const container = () => {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: 600 })
  Object.defineProperty(el, 'clientHeight', { value: 400 })
  return { current: el }
}
const plan = {
  segments: [
    { kind: 'level', t1: 1, p1: 30, t2: 2, p2: 30, color: '#fff', label: 'On the pane 30' },
    { kind: 'level', t1: 1, p1: 5, t2: 2, p2: 5, color: '#fff', label: 'Below the pane 5' },   // y 350: in the volume pane
  ],
  hlines: [
    { kind: 'trigger', price: 25, color: '#fff', label: 'Trigger 25' },
    { kind: 'stop', price: 2, color: '#fff', label: 'Stop 2' },                              // y 380
  ],
  markers: [],
}

describe('Chart IQ levels stay on the price pane', () => {
  it('a level on the price pane draws its line and label; one below it draws neither', () => {
    const { container: root } = render(<ChartIqOverlay chart={chart} series={series} containerRef={container()} plan={plan} candles={[]} />)
    const text = root.textContent
    expect(text).toContain('On the pane 30')
    expect(text).toContain('Trigger 25')
    expect(text).not.toContain('Below the pane 5')
    expect(text).not.toContain('Stop 2')
    expect(root.querySelectorAll('[data-chart-iq-seg]').length).toBe(1)
    expect(root.querySelectorAll('[data-chart-iq-hline]').length).toBe(1)
  })

  it('a sloped line crossing the pane edge keeps its visible part, clipped to the price pane; its label shows only where its end is on the pane', () => {
    const cross = { segments: [{ kind: 'trend', t1: 1, p1: 30, t2: 2, p2: 0, color: '#fff', label: 'Trend into volume' }], hlines: [], markers: [] }
    const { container: root } = render(<ChartIqOverlay chart={chart} series={series} containerRef={container()} plan={cross} candles={[]} />)
    const line = root.querySelector('[data-chart-iq-seg] line')
    expect(line).not.toBeNull()
    const rect = root.querySelector('clipPath rect')
    expect(Number(rect.getAttribute('height'))).toBe(PANE_H)
    expect(line.getAttribute('clip-path')).toMatch(/^url\(#/)
    expect(root.textContent).not.toContain('Trend into volume')
  })
})
