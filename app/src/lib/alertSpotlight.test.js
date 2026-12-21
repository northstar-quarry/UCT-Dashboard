// X1 / D3 (2026-12-20): the alert a notification opened the chart on — the store and the pulsing line.
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  getAlertSpotlight, setAlertSpotlight, updateAlertSpotlight, subscribeAlertSpotlight,
  spotlightFor, spotlightLineOptions, mountSpotlightLine, PULSE_MS, PULSE_STEP_MS, SPOTLIGHT_COLOR,
  includeLevelInAutoscale, spotlightOffScreen, SPOTLIGHT_FIT_PAD,
} from './alertSpotlight'

afterEach(() => setAlertSpotlight(null))

function fakeSeries() {
  const lines = []
  return {
    lines,
    createPriceLine: vi.fn((o) => { const l = { o: { ...o }, applyOptions: vi.fn((p) => Object.assign(l.o, p)) }; lines.push(l); return l }),
    removePriceLine: vi.fn((l) => { const i = lines.indexOf(l); if (i >= 0) lines.splice(i, 1) }),
  }
}

describe('the spotlight store', () => {
  it('set / update / clear, and every set is a new pulse', () => {
    const seen = []
    const off = subscribeAlertSpotlight(() => seen.push(getAlertSpotlight()))
    setAlertSpotlight({ id: 'a1', sym: 'nvda' })
    const first = getAlertSpotlight()
    expect(first).toMatchObject({ id: 'a1', sym: 'NVDA', price: null })
    updateAlertSpotlight('a1', { price: 140.5 })
    expect(getAlertSpotlight()).toMatchObject({ id: 'a1', sym: 'NVDA', price: 140.5, seq: first.seq })
    updateAlertSpotlight('other', { price: 1 })           // another alert's answer never lands on this one
    expect(getAlertSpotlight().price).toBe(140.5)
    setAlertSpotlight({ id: 'a1', sym: 'NVDA', price: 141 })
    expect(getAlertSpotlight().seq).toBeGreaterThan(first.seq)
    setAlertSpotlight(null)
    expect(getAlertSpotlight()).toBeNull()
    off()
    expect(seen.length).toBe(4)
  })

  it('an empty id is no spotlight', () => {
    setAlertSpotlight({ id: '  ' })
    expect(getAlertSpotlight()).toBeNull()
  })

  it('a chart draws it only for its own symbol, once the level is known', () => {
    setAlertSpotlight({ id: 'a1', sym: 'NVDA' })
    expect(spotlightFor(getAlertSpotlight(), 'NVDA')).toBeNull()   // level not known yet
    updateAlertSpotlight('a1', { price: 140 })
    expect(spotlightFor(getAlertSpotlight(), 'nvda')).toBe(getAlertSpotlight())
    expect(spotlightFor(getAlertSpotlight(), 'AMD')).toBeNull()
  })
})

describe('the line', () => {
  it('is gold, labelled, solid', () => {
    expect(spotlightLineOptions(140, true)).toMatchObject({ price: 140, color: SPOTLIGHT_COLOR, lineWidth: 3, lineStyle: 0, title: 'Alert', axisLabelVisible: true })
    expect(spotlightLineOptions(140, false).lineWidth).toBe(1)
  })

  it('pulses for PULSE_MS, then holds steady, and the cleanup removes it', () => {
    vi.useFakeTimers()
    try {
      const s = fakeSeries()
      const stop = mountSpotlightLine(s, { id: 'a1', sym: 'NVDA', price: 140 }, { reducedMotion: false })
      expect(s.lines.length).toBe(1)
      const widths = []
      for (let t = 0; t < PULSE_MS; t += PULSE_STEP_MS) { vi.advanceTimersByTime(PULSE_STEP_MS); widths.push(s.lines[0].o.lineWidth) }
      expect(new Set(widths.slice(0, -1)).size, 'NON-VACUITY: the width alternates').toBe(2)
      expect(s.lines[0].o.lineWidth, 'the pulse ends steady').toBe(2)
      const calls = s.lines[0].applyOptions.mock.calls.length
      vi.advanceTimersByTime(PULSE_MS * 3)
      expect(s.lines[0].applyOptions.mock.calls.length, 'the pulse kept running').toBe(calls)
      stop()
      expect(s.lines.length).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('reduced motion: steady from the start, no timer', () => {
    vi.useFakeTimers()
    try {
      const s = fakeSeries()
      const stop = mountSpotlightLine(s, { id: 'a1', sym: 'NVDA', price: 140 }, { reducedMotion: true })
      expect(s.lines[0].o.lineWidth).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
      stop()
      expect(s.lines.length).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('nothing to draw: no series, no level', () => {
    expect(typeof mountSpotlightLine(null, { price: 1 })).toBe('function')
    const s = fakeSeries()
    mountSpotlightLine(s, { id: 'a', sym: 'X', price: null })()
    expect(s.createPriceLine).not.toHaveBeenCalled()
  })
})

// Lane Y4 (2026-12-20): an alert level off the visible range is fitted into view.
describe('includeLevelInAutoscale', () => {
  const fit = (lo, hi) => ({ priceRange: { minValue: lo, maxValue: hi }, margins: { above: 4, below: 4 } })

  it('a level above the range raises the top past it (with room for the label); the bottom stays', () => {
    const out = includeLevelInAutoscale(fit(100, 120), 150)
    expect(out.priceRange.minValue).toBe(100)
    expect(out.priceRange.maxValue).toBeCloseTo(150 + 50 * SPOTLIGHT_FIT_PAD)
    expect(out.margins, 'the rest of the answer is kept').toEqual({ above: 4, below: 4 })
  })

  it('a level below the range lowers the bottom past it; the top stays', () => {
    const out = includeLevelInAutoscale(fit(100, 120), 80)
    expect(out.priceRange.maxValue).toBe(120)
    expect(out.priceRange.minValue).toBeCloseTo(80 - 40 * SPOTLIGHT_FIT_PAD)
  })

  it('a level already inside, no level, or no range: the same answer, untouched', () => {
    const inside = fit(100, 120)
    expect(includeLevelInAutoscale(inside, 110)).toBe(inside)
    expect(includeLevelInAutoscale(inside, 100)).toBe(inside)
    expect(includeLevelInAutoscale(inside, null)).toBe(inside)
    expect(includeLevelInAutoscale(inside, 'x')).toBe(inside)
    expect(includeLevelInAutoscale(inside, -5)).toBe(inside)
    expect(includeLevelInAutoscale(null, 150)).toBe(null)
    const empty = { priceRange: null }
    expect(includeLevelInAutoscale(empty, 150)).toBe(empty)
  })
})

describe('spotlightOffScreen', () => {
  const series = (yOf, h = 400) => ({ priceToCoordinate: yOf, getPane: () => ({ getHeight: () => h }) })

  it('above the pane (negative y) or below it (y past the height) is off-screen', () => {
    expect(spotlightOffScreen(series(() => -12), 150)).toBe(true)
    expect(spotlightOffScreen(series(() => 412), 80)).toBe(true)
  })

  it('inside the pane is on-screen', () => {
    expect(spotlightOffScreen(series(() => 0), 1)).toBe(false)
    expect(spotlightOffScreen(series(() => 200), 1)).toBe(false)
    expect(spotlightOffScreen(series(() => 400), 1)).toBe(false)
  })

  it('a chart that cannot place it yet (no bars, no pane, a throwing series) is not acted on', () => {
    expect(spotlightOffScreen(series(() => null), 1)).toBe(false)
    expect(spotlightOffScreen(series(() => -5, 0), 1)).toBe(false)
    expect(spotlightOffScreen(series(() => { throw new Error('gone') }), 1)).toBe(false)
    expect(spotlightOffScreen(null, 1)).toBe(false)
    expect(spotlightOffScreen(series(() => -5), null)).toBe(false)
  })
})
