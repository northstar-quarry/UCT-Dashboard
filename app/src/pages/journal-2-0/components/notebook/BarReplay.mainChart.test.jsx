// Replay is the member's MAIN chart: its settings, indicators, volume and header (owner go 2026-12-22). BarReplay hands
// it the bars revealed so far; ReplayChart mounts ChartPane on them.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const pane = vi.hoisted(() => ({ props: null, broken: false }))
vi.mock('../../../../components/chart/pane/ChartPane', () => ({ default: (props) => { if (pane.broken) throw new Error('chunk'); pane.props = props; return <div data-testid="pane" /> } }))

const main = vi.hoisted(() => ({ ext: true, own: { background: '#fcf3cf' }, write: () => {} }))
vi.mock('../../../../components/chart/pane/useChartSurfaceSettings', () => ({ default: () => ({ canvasCs: { extendedHoursShading: main.ext }, ownChartSource: main.own, write: main.write }) }))

import BarReplay from './BarReplay'

const ALL = Array.from({ length: 600 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10, h: 11, l: 9, c: 10, v: 5 }))
const show = (props = {}) => render(<BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
  windowBars={(all) => ({ bars: all.slice(500, 520), startIdx: 3 })} {...props} />)
beforeEach(() => {
  pane.props = null
  pane.broken = false
  main.ext = true
  document.documentElement.style.setProperty('--accent', '#7a5c16')
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: ALL }) }))
})

describe('the replay chart', () => {
  it('is the main chart with its full header, and none of today\'s facts', async () => {
    show(); await screen.findByTestId('pane')
    expect(pane.props).toMatchObject({ sym: 'NVDA', tf: 'D', density: 'full', liveFacts: false, tfCodes: ['D'] })
    // the SAME reader the steps use, so an hours press moves both in one render
    expect(pane.props.stored).toBe(main.own)
    expect(pane.props.onStore).toBe(main.write)
  })

  it('draws the revealed bars and never a later one, with 400 bars before them so a 200-bar average is right', async () => {
    show(); await screen.findByTestId('pane')
    const drawn = () => pane.props.stockChartProps.barsOverride
    expect(drawn()).toEqual(ALL.slice(100, 503))
    fireEvent.click(screen.getByRole('button', { name: 'Step forward one bar' }))
    expect(drawn()).toEqual(ALL.slice(100, 504))
  })

  it('is cut off from everything live, and from the member\'s later drawings', async () => {
    show(); await screen.findByTestId('pane')
    expect(pane.props.stockChartProps).toMatchObject({ liveUpdates: false, backgroundWarm: false, hotkeysActive: false, showDrawingTools: false, annotations: [] })
  })

  it('a marker shows only once its bar is revealed: scrubbing back never drags it onto an earlier bar', async () => {
    show({ markersAt: (idx, bars) => [{ time: bars[2].t, text: 'note' }] }); await screen.findByTestId('pane')
    expect(pane.props.stockChartProps.markers).toHaveLength(1)                        // 3 bars shown: it is the third
    fireEvent.change(screen.getByLabelText('Replay position'), { target: { value: '2' } })
    expect(pane.props.stockChartProps.markers).toEqual([])
  })

  it('a chart that cannot load says so inside the replay, and the page behind it stands', async () => {
    pane.broken = true
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<><p>the note</p><BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
      windowBars={(all) => ({ bars: all.slice(500, 520), startIdx: 3 })} /></>)
    expect(await screen.findByRole('alert')).toHaveTextContent('The chart couldn’t load. Reload the page to try again.')
    expect(screen.getByText('the note')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close replay' })).toBeInTheDocument()
    quiet.mockRestore()
  })

  it('a price line keeps its own colour; one without takes the site accent as a real colour', async () => {
    show({ priceLines: [{ price: 100, title: 'stop', color: '#ef4444' }, { price: 90, title: 'entry' }, { price: null }] })
    await screen.findByTestId('pane')
    expect(pane.props.stockChartProps.priceLines.map((l) => [l.title, l.color])).toEqual([['stop', '#ef4444'], ['entry', '#7a5c16']])
  })
})

describe('intraday: the steps are the bars the chart draws', () => {
  // Wed 2026-12-16, 5-minute bars 15:50 to 16:20 New York, then Thu 09:30 and 09:35
  const at = (iso) => Date.parse(`${iso}-05:00`) / 1000
  const times = ['2026-12-16T15:50:00', '2026-12-16T15:55:00', '2026-12-16T16:00:00', '2026-12-16T16:05:00', '2026-12-17T09:30:00', '2026-12-17T09:35:00'].map(at)
  const five = (props) => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: times.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })) }) }))
    return show({ tf: '5', windowBars: (all) => ({ bars: all, startIdx: 2 }), ...props })
  }
  const drawn = () => pane.props.stockChartProps.barsOverride.map((b) => b.t)
  const step = () => fireEvent.click(screen.getByRole('button', { name: 'Step forward one bar' }))

  it('on a regular-hours chart a step from the close is the next open, never a hidden after-hours bar', async () => {
    main.ext = false
    five(); await screen.findByTestId('pane')
    expect(drawn()).toEqual(times.slice(0, 2))
    step()
    expect(drawn().at(-1)).toBe(at('2026-12-17T09:30:00'))
    expect(pane.props.stockChartProps.forceExtendedHours).toBeNull()
  })

  it('on an extended-hours chart it steps through them; switching to regular hours keeps the place', async () => {
    const view = five(); await screen.findByTestId('pane')
    step(); step(); step()
    expect(drawn().at(-1)).toBe(at('2026-12-17T09:30:00'))
    main.ext = false
    view.rerender(<BarReplay symbol="NVDA" tf="5" title="NVDA replay" autoplay={false} onClose={() => {}} windowBars={(all) => ({ bars: all, startIdx: 2 })} />)
    expect(drawn()).toEqual([times[0], times[1], times[4]])
  })

  it('a marker sits on its own bar: its time is the chart\'s New York clock, not raw UTC', async () => {
    five({ markersAt: (idx, bars) => [{ time: bars[1].t, text: 'BUY' }] }); await screen.findByTestId('pane')
    expect(pane.props.stockChartProps.markers).toEqual([{ time: Date.parse('2026-12-16T15:55:00Z') / 1000, text: 'BUY' }])
  })

  it('a trade made after hours shows its after-hours bars whatever the setting', async () => {
    main.ext = false
    five({ tfNote: '5-minute bars', moments: [at('2026-12-16T16:05:00'), at('2026-12-17T09:35:00')] }); await screen.findByTestId('pane')
    step()
    expect(drawn().at(-1)).toBe(at('2026-12-16T16:00:00'))
    expect(pane.props.stockChartProps.forceExtendedHours).toBe(true)
    expect(screen.getByText('5-minute bars, after hours included')).toBeInTheDocument()
  })
})
