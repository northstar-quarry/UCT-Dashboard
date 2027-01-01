import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { createRef } from 'react'
import ChartSpokenSummary, { SETTLE_MS, LIVE_CLEAR_MS } from './ChartSpokenSummary'
import ScrubAnnouncer, { THROTTLE_MS } from './ScrubAnnouncer'
import { createScrubStore } from '../../pages/charts/mobile/scrubReadout'

function series(n, start = 100) {
  const out = []
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 10, 1) + i * 86400000).toISOString().slice(0, 10)
    const c = start + i
    out.push({ t: d, o: c - 0.5, h: c + 1, l: c - 1, c })
  }
  return out
}

function setTouch(on) {
  window.matchMedia = vi.fn().mockImplementation((q) => ({
    matches: on && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }))
}

describe('ChartSpokenSummary', () => {
  let bars
  const readBars = () => bars
  beforeEach(() => { vi.useFakeTimers(); bars = series(20); setTouch(true) })
  afterEach(() => { vi.useRealTimers() })

  function mount(props = {}) {
    const apiRef = createRef()
    const rangeRef = { current: { from: '2026-11-01', to: '2026-11-20' } }
    const utils = render(
      <div role="region" aria-label="NVDA daily price chart">
        <ChartSpokenSummary apiRef={apiRef} rangeRef={rangeRef} sym="NVDA" tf="D" readBars={readBars} {...props} />
      </div>,
    )
    return { ...utils, apiRef, rangeRef }
  }

  it('writes the summary once the chart settles, and speaks it once on a phone', () => {
    mount()
    expect(screen.getByTestId('chart-summary').textContent).toBe('')
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    const text = screen.getByTestId('chart-summary').textContent
    expect(text).toMatch(/^NVDA daily chart, Nov 1(, 2026)? to Nov 20(, 2026)?\. Last 119\.00, up /)   // (the year: once it is not this one)
    expect(screen.getByTestId('chart-summary-live').textContent).toBe(text)
    // the live line is emptied, so browsing does not read it twice
    act(() => { vi.advanceTimersByTime(LIVE_CLEAR_MS) })
    expect(screen.getByTestId('chart-summary-live').textContent).toBe('')
  })

  it('a tick (same days on screen) changes nothing and says nothing', () => {
    const { apiRef } = mount()
    act(() => { vi.advanceTimersByTime(SETTLE_MS + LIVE_CLEAR_MS) })
    const before = screen.getByTestId('chart-summary').textContent
    bars = bars.map((b, i) => (i === bars.length - 1 ? { ...b, c: b.c + 2 } : b))
    act(() => { apiRef.current.poke(); vi.advanceTimersByTime(SETTLE_MS) })
    expect(screen.getByTestId('chart-summary').textContent).toBe(before)
    expect(screen.getByTestId('chart-summary-live').textContent).toBe('')
  })

  it('a range change is spoken once, after the pan settles (not per frame)', () => {
    const { apiRef, rangeRef } = mount()
    act(() => { vi.advanceTimersByTime(SETTLE_MS + LIVE_CLEAR_MS) })
    for (let k = 0; k < 10; k++) {
      rangeRef.current = { from: `2026-11-0${(k % 5) + 2}`, to: '2026-11-15' }
      act(() => { apiRef.current.poke(); vi.advanceTimersByTime(50) })
    }
    expect(screen.getByTestId('chart-summary-live').textContent).toBe('')
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(screen.getByTestId('chart-summary-live').textContent).toMatch(/to Nov 15(, 2026)?\. Closed at /)
  })

  it('on a desktop board it stays quiet unless its chart holds focus, but the summary is still written', () => {
    setTouch(false)
    mount()
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(screen.getByTestId('chart-summary').textContent).toMatch(/^NVDA daily chart/)
    expect(screen.getByTestId('chart-summary-live').textContent).toBe('')
  })

  it('a new symbol is a new summary', () => {
    const { rerender } = mount()
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    rerender(
      <div role="region" aria-label="AMD daily price chart">
        <ChartSpokenSummary rangeRef={{ current: { from: '2026-11-01', to: '2026-11-20' } }} sym="AMD" tf="D" readBars={readBars} />
      </div>,
    )
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(screen.getByTestId('chart-summary').textContent).toMatch(/^AMD daily chart/)
  })

  it('no bars held: nothing is said', () => {
    bars = null
    mount()
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(screen.getByTestId('chart-summary').textContent).toBe('')
  })
})

describe('ScrubAnnouncer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const bar = (close, day) => ({ close, base: 100, time: `2026-12-${String(day).padStart(2, '0')}` })

  it('says the first bar at once, then at most one per throttle window, and always the bar the finger stopped on', () => {
    const store = createScrubStore()
    render(<ScrubAnnouncer store={store} />)
    const line = () => screen.getByTestId('scrub-announce').textContent
    act(() => { store.set(bar(101, 1)) })
    expect(line()).toBe('Dec 1, 2026, 101.00, up 1.00 percent')
    // a fast sweep across many bars: nothing new is said inside the window
    for (let d = 2; d <= 9; d++) act(() => { store.set(bar(100 + d, d)); vi.advanceTimersByTime(50) })
    expect(line()).toBe('Dec 1, 2026, 101.00, up 1.00 percent')
    // the finger lifts on Dec 9: the trailing call still says where it stopped
    act(() => { store.set(null) })
    act(() => { vi.advanceTimersByTime(THROTTLE_MS) })
    expect(line()).toBe('Dec 9, 2026, 109.00, up 9.00 percent')
  })
})
