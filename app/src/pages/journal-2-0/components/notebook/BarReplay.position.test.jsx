// ⛔ (2026-12-21) THE REPLAY IS POSITIONED IN THE SAME RENDER THAT SHOWS ITS BARS.
//
// BarReplay used to set its position (`idx = startIdx`) in the chart's passive effect, one commit AFTER the bars
// rendered. In that gap the controls were live at idx 0 and the caller's status already read "At the note", and a
// Step pressed there was overwritten when the effect ran. ChartPlanPanel.asOfDay.test.jsx lost its step that way in
// two loaded full-suite runs (49175754772, 48422326410) at different pinned hours: a race, not the clock.
//
// The gap is observable without a race: every render the caller's `statusAt` sees with bars must already be at the
// start index. On the old code the first one was at 0.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import BarReplay from './BarReplay'

const data = vi.hoisted(() => ({ setData: [] }))
vi.mock('lightweight-charts', () => ({
  createChart: () => ({
    addSeries: () => ({
      setData: (rows) => data.setData.push(rows.length), update: () => {},
      createPriceLine: () => ({}), removePriceLine: () => {},
    }),
    timeScale: () => ({ setVisibleRange: () => {} }),
    remove: () => {},
  }),
  createSeriesMarkers: () => ({ setMarkers: () => {} }),
  CandlestickSeries: {},
  LineStyle: { Dashed: 2 },
  ColorType: { Solid: 'solid' },
}))

const day = (t, c) => ({ t, o: c, h: c + 1, l: c - 1, c })
const BARS = [day('2026-03-10', 100), day('2026-03-11', 101), day('2026-03-12', 102), day('2026-03-13', 96), day('2026-03-16', 98)]
const START = 3

beforeEach(() => {
  data.setData.length = 0
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: BARS }) }))
})

describe('the replay position', () => {
  it('every render that shows the bars is already at the start index, and a step moves from there', async () => {
    const seen = []
    const statusAt = (idx) => { seen.push(idx); return { label: `at ${idx}`, value: null, tone: null } }
    render(<BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
      windowBars={(all) => ({ bars: all, startIdx: START })} statusAt={statusAt} />)
    expect(await screen.findByText(`at ${START}`)).toBeInTheDocument()
    expect(seen.length).toBeGreaterThan(0)              // control: the caller's status was asked at all
    expect(seen.filter((i) => i !== START)).toEqual([])  // never at 0 (or anywhere else) before positioned
    expect(data.setData.at(-1)).toBe(START)              // the chart shows the revealed bars, not a blank
    fireEvent.click(screen.getByRole('button', { name: 'Step forward one bar' }))
    expect(await screen.findByText(`at ${START + 1}`)).toBeInTheDocument()
  })
})
