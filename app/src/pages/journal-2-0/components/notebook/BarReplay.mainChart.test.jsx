// Replay is the member's MAIN chart: its settings, indicators, volume and header (owner go 2026-12-22). BarReplay hands
// it the bars revealed so far; ReplayChart mounts ChartPane on them.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const pane = vi.hoisted(() => ({ props: null }))
vi.mock('../../../../components/chart/pane/ChartPane', () => ({ default: (props) => { pane.props = props; return <div data-testid="pane" /> } }))

import BarReplay from './BarReplay'

const ALL = Array.from({ length: 600 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10, h: 11, l: 9, c: 10, v: 5 }))
const show = (props = {}) => render(<BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
  windowBars={(all) => ({ bars: all.slice(500, 520), startIdx: 3 })} {...props} />)
beforeEach(() => {
  pane.props = null
  document.documentElement.style.setProperty('--accent', '#7a5c16')
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: ALL }) }))
})

describe('the replay chart', () => {
  it('is the main chart with its full header, and none of today\'s facts', async () => {
    show(); await screen.findByTestId('pane')
    expect(pane.props).toMatchObject({ sym: 'NVDA', tf: 'D', stored: null, density: 'full', liveFacts: false, tfCodes: ['D'] })
    expect(pane.props.onStore).toBeUndefined()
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

  it('a price line keeps its own colour; one without takes the site accent as a real colour', async () => {
    show({ priceLines: [{ price: 100, title: 'stop', color: '#ef4444' }, { price: 90, title: 'entry' }, { price: null }] })
    await screen.findByTestId('pane')
    expect(pane.props.stockChartProps.priceLines.map((l) => [l.title, l.color])).toEqual([['stop', '#ef4444'], ['entry', '#7a5c16']])
  })
})
