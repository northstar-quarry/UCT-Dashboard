import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// 2026-12-05 Sunday Scans: the daily charts' big centred watermark (symbol, company,
// sector, industry) sat over the candles. ?wm=soft halves its opacity and keeps only
// the symbol/company lines. Absent = the watermark exactly as before.
const seen = []
vi.mock('../components/StockChart', () => ({
  default: (props) => { seen.push(props); return <canvas data-testid="stock-chart" width={8} height={8} /> },
}))
const { default: ChartRender } = await import('./ChartRender')

function stub(settings) {
  vi.stubGlobal('fetch', vi.fn((input) => {
    const url = String(typeof input === 'string' ? input : (input?.url || ''))
    if (url.includes('/api/r/chart-settings')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ chart_settings: settings }) })
    if (url.includes('/api/ticker-meta/')) return Promise.resolve({ ok: true, json: async () => ({ name: '' }) })
    if (url.includes('/api/bars/')) return Promise.resolve({ ok: true, json: async () => ({ bars: [] }) })
    return Promise.resolve({ ok: false })
  }))
}
const mount = (q) => render(<MemoryRouter initialEntries={[`/r/chart?${q}`]}><ChartRender /></MemoryRouter>)
const lastOverride = () => seen[seen.length - 1]?.settingsOverride
afterEach(() => { cleanup(); vi.unstubAllGlobals(); seen.length = 0 })

describe('ChartRender ?wm=soft', () => {
  it('halves the owner watermark opacity and drops sector/industry/theme lines', async () => {
    stub({ watermark: { opacity: 0.3, lines: { ticker: true, company: true, sector: true, industry: true } } })
    mount('sym=QQQ&tf=D&wm=soft')
    await waitFor(() => expect(lastOverride()?.watermark?.opacity).toBeCloseTo(0.15))
    const lines = lastOverride().watermark.lines
    expect(lines).toMatchObject({ ticker: true, company: true, sector: false, industry: false, theme: false })
  })
  it('with no owner opacity it halves the schema default', async () => {
    stub(null)
    mount('sym=QQQ&tf=D&wm=soft')
    await waitFor(() => expect(lastOverride()?.watermark?.opacity).toBeCloseTo(0.035))
  })
  it('CONTROL: without the param the watermark is untouched', async () => {
    stub({ watermark: { opacity: 0.3, lines: { sector: true } } })
    mount('sym=QQQ&tf=D')
    await waitFor(() => expect(lastOverride()?.watermark?.opacity).toBe(0.3))
    expect(lastOverride().watermark.lines.sector).toBe(true)
  })
})
