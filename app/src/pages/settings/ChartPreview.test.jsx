// Settings > Charts showpiece (owner's pick B, 2026-12-06): a small chart drawn from the member's own chart settings,
// so a colour, type, grid or volume change shows before they open a chart.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import ChartPreview, { previewBars } from './ChartPreview'
import { mergeChartSettings } from '../../components/chart/chartDefaults'

const cs = (patch = {}) => ({ ...mergeChartSettings(null), ...patch })
const svg = (c) => render(<ChartPreview settings={c} />).container.querySelector('svg')

describe('<ChartPreview>', () => {
  it('paints the canvas colour and draws candles in the up and down colours', () => {
    const c = cs({ background: '#101010', candles: { ...mergeChartSettings(null).candles, upColor: '#00ff00', downColor: '#ff0000' } })
    const el = svg(c)
    expect(el.querySelector('[data-bg]').getAttribute('fill')).toBe('#101010')
    const fills = [...el.querySelectorAll('[data-body]')].map((r) => r.getAttribute('fill'))
    expect(fills).toContain('#00ff00')
    expect(fills).toContain('#ff0000')
  })
  it('grid off: no grid lines; on: grid lines', () => {
    const base = mergeChartSettings(null)
    expect(svg(cs({ grid: { ...base.grid, visible: false } })).querySelectorAll('[data-grid]').length).toBe(0)
    expect(svg(cs({ grid: { ...base.grid, visible: true } })).querySelectorAll('[data-grid]').length).toBeGreaterThan(0)
  })
  it('line type draws one line, no candle bodies', () => {
    const el = svg(cs({ chartType: 'line' }))
    expect(el.querySelectorAll('[data-body]').length).toBe(0)
    expect(el.querySelector('[data-line]')).not.toBeNull()
  })
  it('volume in its own pane draws the divider; hidden volume draws no volume', () => {
    const v = mergeChartSettings(null).volume
    expect(svg(cs({ volume: { ...v, visible: true, separatePane: true } })).querySelector('[data-vol-divider]')).not.toBeNull()
    expect(svg(cs({ volume: { ...v, visible: false } })).querySelectorAll('[data-vol]').length).toBe(0)
  })
  it('the bars are fixed (same picture every render), and fit the frame', () => {
    const a = previewBars(40, 200); const b = previewBars(40, 200)
    expect(a).toEqual(b)
    for (const bar of a) { expect(bar.h).toBeGreaterThanOrEqual(0); expect(bar.l).toBeLessThanOrEqual(200) }
  })
})
