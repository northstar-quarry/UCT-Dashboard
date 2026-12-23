// The replay chart is the Notebook's own lightweight-charts instance (BarReplay.jsx), so it takes the member's look by
// value. Lane FIN-A11Y gave it the site theme's colours; owner 2026-12-19: every chart location looks like the MAIN chart
// widget, so its canvas, grid and candles are the main chart's (2026-12-22). Only the accent is still the site's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import BarReplay, { replayChartColors } from './BarReplay'
import { mergeChartSettings } from '../../../../components/chart/chartDefaults'

const main = vi.hoisted(() => ({ settings: null, theme: 'default' }))
vi.mock('../../../../components/chart/pane/useChartSurfaceSettings', async () => {
  const { mergeChartSettings: merge } = await import('../../../../components/chart/chartDefaults')
  return { default: () => ({ canvasCs: merge(main.settings), theme: main.theme }) }
})

const made = vi.hoisted(() => ({ chart: [], series: [], lines: [] }))
vi.mock('lightweight-charts', () => ({
  createChart: (_el, opts) => {
    made.chart.push(opts)
    return {
      addSeries: (_k, o) => { made.series.push(o); return { setData: () => {}, update: () => {}, createPriceLine: (l) => made.lines.push(l), removePriceLine: () => {} } },
      timeScale: () => ({ setVisibleRange: () => {} }),
      remove: () => {},
    }
  },
  createSeriesMarkers: () => ({ setMarkers: () => {} }),
  CandlestickSeries: {},
  LineStyle: { Dashed: 2 },
  ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
}))

const BARS = [
  { t: '2026-08-03', o: 100, h: 102, l: 99, c: 101 },
  { t: '2026-08-04', o: 101, h: 105, l: 100, c: 104 },
]
const LIGHT = {
  '--bg-surface': '#f4f5f6', '--text-muted': '#57606a', '--border': '#e3e5e7',
  '--gain': '#1c7a45', '--loss': '#b12f2f', '--accent': '#7a5c16',
}
const root = document.documentElement
const setTheme = (vars) => { for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v) }
const clearTheme = () => { for (const k of Object.keys(LIGHT)) root.style.removeProperty(k) }

beforeEach(() => {
  main.settings = null; main.theme = 'default'
  made.chart.length = 0; made.series.length = 0; made.lines.length = 0
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: BARS }) }))
})
afterEach(() => { clearTheme(); vi.restoreAllMocks() })

const open = async () => {
  render(<BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
    priceLines={[{ price: 100, title: 'entry' }]} />)
  await screen.findByLabelText('Replay position')
}

const MAIN = {
  background: '#fcf3cf', bgMode: 'solid', textColor: '#1f2328', textSize: 13, grid: { color: 'rgba(0,0,0,0.08)', visible: false },
  candles: { upColor: '#0a7a3c', downColor: '#a01525', upWick: '#0b8b44', downWick: '#b01727' },
}

describe('the replay chart is the member\'s main chart', () => {
  it('draws the main chart\'s canvas, text, grid and candles, whatever the site theme', async () => {
    main.settings = MAIN
    setTheme(LIGHT)
    await open()
    const o = made.chart[0]
    expect(o.layout.background).toEqual({ type: 'solid', color: '#fcf3cf' })
    expect(o.layout).toMatchObject({ textColor: '#1f2328', fontSize: 13 })
    expect(o.grid.vertLines).toEqual({ color: 'rgba(0,0,0,0.08)', visible: false })
    expect(made.series[0]).toMatchObject({
      upColor: '#0a7a3c', downColor: '#a01525', wickUpColor: '#0b8b44', wickDownColor: '#b01727',
    })
    // a price line with no colour of its own takes the site's accent
    expect(made.lines[0].color).toBe('#7a5c16')
  })

  it('draws a gradient canvas as a gradient, and the /charts sunrise theme on its own canvas', () => {
    const cs = mergeChartSettings({ bgMode: 'gradient', bgGradient: { top: '#101820', bottom: '#202830' } })
    expect(replayChartColors(cs, 'default').background).toEqual({ type: 'gradient', topColor: '#101820', bottomColor: '#202830' })
    expect(replayChartColors(cs, 'sunrise').background).toEqual({ type: 'solid', color: '#eaf1fa' })
  })

  it('with nothing saved it is the default chart (never unstyled)', async () => {
    await open()
    const d = mergeChartSettings(null)
    expect(made.chart[0].layout.background.color).toBe(d.background)
    expect(made.series[0].upColor).toBe(d.candles.upColor)
    expect(made.lines[0].color).toBe('#c9a84c')
  })

  it('a line that brings its own colour keeps it', async () => {
    render(<BarReplay symbol="NVDA" tf="D" title="NVDA replay" autoplay={false} onClose={() => {}}
      priceLines={[{ price: 100, title: 'stop', color: '#ef4444' }]} />)
    await screen.findByLabelText('Replay position')
    expect(made.lines[0].color).toBe('#ef4444')
  })
})
