// A chart in a note draws the member's MAIN chart, live: its settings, indicators and header (owner 2026-12-19, and
// 2026-12-22 when `/chart` was found still drawing the copy stamped at insert). What stays frozen is the evidence.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'

const got = vi.hoisted(() => ({ pane: null }))
vi.mock('../../../../components/chart/pane/ChartPane', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef(function Pane(props) { got.pane = props; return <div /> }) }
})
const main = vi.hoisted(() => ({ source: null, writes: [] }))
vi.mock('../../../../components/chart/pane/useChartSurfaceSettings', () => ({
  default: () => ({ ownChartSource: main.source, write: (next) => main.writes.push(next) }),
}))

import ChartEmbed from './ChartEmbed'

const MAIN = { background: '#101820', indicatorInstances: [{ id: 'ema9' }] }
const STAMP = { background: '#5a1020', indicatorInstances: [] }
const attrs = (over = {}, params = {}) => ({
  widgetId: 'chart', mode: 'snapshot', params: { symbol: 'NVDA', tf: 'D', to: '2026-03-13', settings: STAMP, ...params }, ...over,
})
beforeEach(() => { got.pane = null; main.source = MAIN; main.writes = [] })
afterEach(() => { vi.useRealTimers() })

describe('a note chart is the main chart', () => {
  it('draws the main chart\'s settings, never the copy stamped in the note', () => {
    const { rerender } = render(<ChartEmbed attrs={attrs()} />)
    expect(got.pane.stored).toBe(MAIN)
    // the member edits their main chart: the note follows
    main.source = { ...MAIN, background: '#ffffff' }
    rerender(<ChartEmbed attrs={attrs()} />)
    expect(got.pane.stored).toBe(main.source)
  })

  it('an edit made on the note chart is written to the main chart, then the host is told', () => {
    const told = vi.fn()
    render(<ChartEmbed attrs={attrs()} onLookEdited={told} />)
    act(() => got.pane.onStore({ background: '#222222' }))
    expect(main.writes).toEqual([{ background: '#222222' }])
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('a trade canvas card (no host doors, no stamp) follows the main chart too', () => {
    render(<ChartEmbed attrs={{ widgetId: 'chart', mode: 'live', params: { symbol: 'AMD', tf: 'W', to: null } }} />)
    expect(got.pane.stored).toBe(MAIN)
    act(() => got.pane.onStore({ a: 1 }))
    expect(main.writes).toEqual([{ a: 1 }])
  })
})

describe('the header: the main chart\'s, with doors only where the note can change', () => {
  it('no door: the header names the ticker and its one timeframe', () => {
    render(<ChartEmbed attrs={attrs()} />)
    expect(got.pane.onSymbolChange).toBeUndefined()
    expect(got.pane.onTfChange).toBeUndefined()
    expect(got.pane.tfCodes).toEqual(['D'])
  })

  it('an editable note: the header changes ticker and timeframe through the host', () => {
    const onSymbolChange = vi.fn(); const onTfChange = vi.fn()
    render(<ChartEmbed attrs={attrs()} onSymbolChange={onSymbolChange} onTfChange={onTfChange} />)
    expect(got.pane.tfCodes).toBeNull()
    got.pane.onSymbolChange('AMD'); got.pane.onTfChange('W')
    expect(onSymbolChange).toHaveBeenCalledWith('AMD')
    expect(onTfChange).toHaveBeenCalledWith('W')
    got.pane.onTfChange('65')                                  // a custom favourite: a note cannot keep it
    expect(onTfChange).toHaveBeenLastCalledWith(null)
  })

  it('today\'s facts (day change, stats) show only while the chart reaches today', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-03-13T20:00:00Z'))
    const facts = (el) => { const v = render(el); const f = got.pane.liveFacts; v.unmount(); return f }
    expect(facts(<ChartEmbed attrs={attrs()} />)).toBe(true)                        // frozen today
    vi.setSystemTime(new Date('2026-03-16T20:00:00Z'))
    expect(facts(<ChartEmbed attrs={attrs()} />)).toBe(false)                       // frozen on an earlier day
    expect(facts(<ChartEmbed attrs={attrs()} peekToNow />)).toBe(true)              // Aftermath runs to now
    expect(facts(<ChartEmbed attrs={attrs({ mode: 'live' })} />)).toBe(true)
  })
})
